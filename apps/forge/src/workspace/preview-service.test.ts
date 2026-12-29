import { once } from "node:events";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { expect, it } from "vitest";
import { startPreviewService } from "./preview-service.js";

it.skipIf(process.platform === "win32")("refuses a busy port and closes its own service", async () => {
  const server = createServer(socket => socket.end());
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No port");
  const url = new URL("http://127.0.0.1:" + address.port);
  try { await expect(startPreviewService("exit 1", url, tmpdir())).rejects.toThrow("free preview port"); }
  finally { server.close(); }
  const stop = await startPreviewService(
    `node -e 'require("node:http").createServer((q,r)=>r.end("ok")).listen(+process.env.PORT,"127.0.0.1")'`,
    url, tmpdir());
  try { expect(await (await fetch(url)).text()).toBe("ok"); }
  finally { await stop(); }
  await expect(fetch(url)).rejects.toThrow();
});
