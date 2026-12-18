# Reproduction: L7 proxy env vars break Node.js `fetch` under `--block-network`

Minimal reproduction for `docker/mcp-gateway#627` on `docker/mcp-gateway` `main` (`4b5180c`).

## Problem

In `pkg/gateway/proxies/l7proxy.go`, `runL7Proxy` sets these environment variables on MCP server containers when `--block-network` and `allowHosts` are active:

```go
target.Env = append(target.Env, "http_proxy="+proxyName+":8080", "https_proxy="+proxyName+":8080")
```

This causes two failures for Node.js MCP servers (such as `mcp/brave-search`):

1. `NODE_USE_ENV_PROXY=1` is not set. Node.js built-in `fetch()` (undici) ignores `http_proxy` and `https_proxy` and dials the target host directly. Under `--block-network`, the direct connection fails with `TypeError: fetch failed`.
2. The proxy values omit the `http://` URL scheme (and uppercase `HTTP_PROXY` / `HTTPS_PROXY` are not set). When `NODE_USE_ENV_PROXY=1` is enabled against a scheme-less value like `docker-mcp-l7proxy-example:8080`, Node.js (`>= 22.21.0`) crashes at startup with `InvalidArgumentError: Invalid URL protocol: the URL must start with 'http:' or 'https:'.`.

Both changes must ship together: add the `http://` scheme (for `http_proxy`, `https_proxy`, `HTTP_PROXY`, and `HTTPS_PROXY`) and set `NODE_USE_ENV_PROXY=1`.

## Run the reproduction

Requires Node.js `>= 22.21.0`. No Docker daemon, API key, or external network access is necessary.

```sh
node repro.mjs
```

The script starts a local HTTP `CONNECT` proxy stub and runs Node.js `fetch()` against `https://api.search.brave.invalid/res/v1/web/search?q=test` in three configurations:

1. Current `l7proxy.go` environment (no `http://` scheme, no `NODE_USE_ENV_PROXY`).
2. `NODE_USE_ENV_PROXY=1` with the current scheme-less proxy value.
3. Fixed environment (`http://` scheme on `http_proxy`, `https_proxy`, `HTTP_PROXY`, `HTTPS_PROXY`, plus `NODE_USE_ENV_PROXY=1`).

### Actual result

`repro.mjs` exits `1`:

- Case 1 sends `0` `CONNECT` requests to the proxy and fails with `FETCH_ERR: fetch failed`.
- Case 2 crashes at startup (`exit=1`) with `InvalidArgumentError: Invalid URL protocol: the URL must start with 'http:' or 'https:'.`.
- Case 3 starts cleanly and sends `CONNECT api.search.brave.invalid:443` to the proxy.

### Expected result

`runL7Proxy` injects valid `http://` proxy URLs (`http_proxy`, `https_proxy`, `HTTP_PROXY`, `HTTPS_PROXY`) and `NODE_USE_ENV_PROXY=1`, so Node.js `fetch()` routes allowed HTTPS hosts through the L7 proxy.

## Fix

- Fork issue: https://github.com/Hebilicious/docker-mcp-gateway/issues/1
- Fork PR: https://github.com/Hebilicious/docker-mcp-gateway/pull/2
