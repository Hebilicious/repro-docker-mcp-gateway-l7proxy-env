import http from "node:http";
import { spawn } from "node:child_process";

const targetURL = "https://api.search.brave.invalid/res/v1/web/search?q=test";
const expectedConnectHost = "api.search.brave.invalid:443";

function runFetch(env) {
  return new Promise((resolve) => {
    const child = spawn(
      process.execPath,
      [
        "-e",
        `fetch(${JSON.stringify(targetURL)}).then(r => console.log("STATUS:", r.status)).catch(e => console.log("FETCH_ERR:", e.message, "| cause:", e.cause?.code || e.cause?.message))`,
      ],
      { env }
    );
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    child.on("close", (code) => {
      resolve({
        code,
        stdout: stdout.trim(),
        stderr: stderr.trim(),
      });
    });
  });
}

const connects = [];
const proxy = http.createServer((_req, res) => {
  res.writeHead(403);
  res.end();
});
proxy.on("connect", (req, clientSocket) => {
  connects.push(req.url);
  // Record the CONNECT request and close the stub tunnel.
  clientSocket.write("HTTP/1.1 403 Forbidden\r\n\r\n");
  clientSocket.destroy();
});

proxy.listen(0, "127.0.0.1", async () => {
  try {
    const { port } = proxy.address();
    const schemeLessHost = `127.0.0.1:${port}`;
    const proxyURL = `http://127.0.0.1:${port}`;

    // Case 1: exact environment shape emitted by pkg/gateway/proxies/l7proxy.go on main (4b5180c).
    connects.length = 0;
    const case1 = await runFetch({
      http_proxy: schemeLessHost,
      https_proxy: schemeLessHost,
    });
    const case1Connects = [...connects];

    console.log("Case 1 - Current l7proxy.go env (no http:// scheme, no NODE_USE_ENV_PROXY):");
    console.log(`  Env: http_proxy=${schemeLessHost} https_proxy=${schemeLessHost}`);
    console.log(`  CONNECT requests received by proxy: ${JSON.stringify(case1Connects)}`);
    console.log(`  Child exit=${case1.code} output: ${case1.stdout || case1.stderr}`);
    console.log();

    // Case 2: enabling NODE_USE_ENV_PROXY=1 against the current scheme-less proxy value.
    connects.length = 0;
    const case2 = await runFetch({
      http_proxy: "docker-mcp-l7proxy-example:8080",
      https_proxy: "docker-mcp-l7proxy-example:8080",
      NODE_USE_ENV_PROXY: "1",
    });
    const case2Error =
      case2.stderr.split("\n").find((line) => line.includes("Error:")) || case2.stderr;

    console.log("Case 2 - NODE_USE_ENV_PROXY=1 with current scheme-less proxy value:");
    console.log(
      "  Env: http_proxy=docker-mcp-l7proxy-example:8080 https_proxy=docker-mcp-l7proxy-example:8080 NODE_USE_ENV_PROXY=1"
    );
    console.log(`  Child exit=${case2.code} startup error: ${case2Error}`);
    console.log();

    // Case 3: fixed env with http:// scheme, uppercase vars, and NODE_USE_ENV_PROXY=1.
    connects.length = 0;
    const case3 = await runFetch({
      http_proxy: proxyURL,
      https_proxy: proxyURL,
      HTTP_PROXY: proxyURL,
      HTTPS_PROXY: proxyURL,
      NODE_USE_ENV_PROXY: "1",
    });
    const case3Connects = [...connects];

    console.log("Case 3 - Fixed env (http:// scheme + HTTP_PROXY/HTTPS_PROXY + NODE_USE_ENV_PROXY=1):");
    console.log(
      `  Env: http_proxy=${proxyURL} https_proxy=${proxyURL} HTTP_PROXY=${proxyURL} HTTPS_PROXY=${proxyURL} NODE_USE_ENV_PROXY=1`
    );
    console.log(`  CONNECT requests received by proxy: ${JSON.stringify(case3Connects)}`);
    console.log();

    const bugReproduced =
      case1Connects.length === 0 &&
      case2.code !== 0 &&
      case3Connects.includes(expectedConnectHost);

    if (bugReproduced) {
      console.error(
        "BUG REPRODUCED: current l7proxy.go env bypasses the L7 proxy (0 CONNECT requests), and setting NODE_USE_ENV_PROXY=1 without an http:// scheme crashes Node.js at startup."
      );
      process.exitCode = 1;
    } else {
      console.log("Unexpected result: bug did not reproduce as expected.");
      process.exitCode = 2;
    }
  } finally {
    proxy.close();
  }
});
