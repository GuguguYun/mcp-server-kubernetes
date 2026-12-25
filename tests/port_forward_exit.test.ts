import { expect, test, describe, beforeAll, afterAll } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import fs from "fs";
import os from "os";
import path from "path";

function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

// Stands in for `kubectl port-forward`: prints the line port_forward waits
// for, records its pid and then runs until it is killed.
const FAKE_KUBECTL = `#!/bin/sh
echo "Forwarding from 127.0.0.1:18080 -> 80"
echo $$ > "$FAKE_KUBECTL_PID_FILE"
exec sleep 300
`;

describe("port_forward when the server exits", () => {
  let dir: string;
  let pidFile: string;

  beforeAll(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "fake-kubectl-"));
    pidFile = path.join(dir, "pid");
    fs.writeFileSync(path.join(dir, "kubectl"), FAKE_KUBECTL, { mode: 0o755 });
  });

  afterAll(() => {
    if (fs.existsSync(pidFile)) {
      const pid = Number(fs.readFileSync(pidFile, "utf8"));
      if (isRunning(pid)) process.kill(pid, "SIGKILL");
    }
    fs.rmSync(dir, { recursive: true, force: true });
  });

  test("stops the kubectl port-forward it started", async () => {
    const transport = new StdioClientTransport({
      command: "bun",
      args: ["src/index.ts"],
      env: {
        ...(process.env as Record<string, string>),
        PATH: `${dir}${path.delimiter}${process.env.PATH}`,
        FAKE_KUBECTL_PID_FILE: pidFile,
      },
      stderr: "pipe",
    });
    const client = new Client({ name: "test-client", version: "1.0.0" });
    await client.connect(transport);

    const result = await client.callTool({
      name: "port_forward",
      arguments: {
        resourceType: "pod",
        resourceName: "web",
        localPort: 18080,
        targetPort: 80,
      },
    });
    expect(result.isError).toBeFalsy();
    const pid = Number(fs.readFileSync(pidFile, "utf8"));
    expect(isRunning(pid)).toBe(true);

    // The SDK's shutdown: end stdin, then SIGTERM if the server is still up.
    await client.close();

    const deadline = Date.now() + 5000;
    while (isRunning(pid) && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    expect(isRunning(pid)).toBe(false);
  });
});
