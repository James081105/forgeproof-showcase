import { createHash, randomUUID } from "node:crypto";
import { mkdir, open, readFile, rename } from "node:fs/promises";
import { dirname } from "node:path";

async function syncDirectory(directory) {
  const handle = await open(directory, "r");
  try {
    await handle.sync();
  } catch (error) {
    if (process.platform !== "win32" || error?.code !== "EPERM") throw error;
  } finally {
    await handle.close();
  }
}

export class DurableRawLog {
  #handle = null;
  #tail = Promise.resolve();

  constructor(path) {
    this.path = path;
  }

  async open() {
    await mkdir(dirname(this.path), { recursive: true });
    this.#handle = await open(this.path, "wx", 0o600);
    await this.#handle.sync();
    await syncDirectory(dirname(this.path));
  }

  append(value) {
    const bytes = Buffer.from(value);
    this.#tail = this.#tail.then(async () => {
      if (this.#handle === null) throw new Error(`durable log is not open: ${this.path}`);
      await this.#handle.write(bytes);
      await this.#handle.sync();
    });
    return this.#tail;
  }

  async close() {
    await this.#tail;
    if (this.#handle === null) return;
    await this.#handle.sync();
    await this.#handle.close();
    this.#handle = null;
  }
}

export class DurableJsonlLog {
  #raw;
  #sequence = 0;

  constructor(path) {
    this.path = path;
    this.#raw = new DurableRawLog(path);
  }

  async open() {
    await this.#raw.open();
  }

  append(event, payload = {}) {
    const record = {
      sequence: this.#sequence++,
      event,
      createdAt: new Date().toISOString(),
      ...payload
    };
    return this.#raw.append(`${JSON.stringify(record)}\n`);
  }

  async close() {
    await this.#raw.close();
  }
}

export async function durableJson(filePath, value) {
  await mkdir(dirname(filePath), { recursive: true });
  const temporary = `${filePath}.tmp-${process.pid}-${randomUUID()}`;
  const handle = await open(temporary, "wx", 0o600);
  try {
    await handle.writeFile(`${JSON.stringify(value, null, 2)}\n`, "utf8");
    await handle.sync();
  } finally {
    await handle.close();
  }
  await rename(temporary, filePath);
  const target = await open(filePath, "r+");
  try {
    await target.sync();
  } finally {
    await target.close();
  }
  await syncDirectory(dirname(filePath));
}

export async function fileDigest(filePath) {
  const bytes = await readFile(filePath);
  return {
    bytes: bytes.byteLength,
    sha256: createHash("sha256").update(bytes).digest("hex")
  };
}
