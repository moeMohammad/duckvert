// Reads the file list of an Electron app.asar (for the packaging tests). The format: a 4-byte
// pickle holding the header size, then a pickle whose payload is a length-prefixed JSON tree.
import { closeSync, openSync, readSync } from 'node:fs';

interface AsarNode {
  files?: Record<string, AsarNode>;
  size?: number;
  offset?: string;
  unpacked?: boolean;
  executable?: boolean;
}

export interface AsarEntry {
  path: string;
  size: number;
  unpacked: boolean;
}

export function readAsarHeader(file: string): AsarNode {
  const fd = openSync(file, 'r');
  try {
    const head = Buffer.alloc(16);
    readSync(fd, head, 0, 16, 0);
    const headerPickleSize = head.readUInt32LE(4);
    const jsonLength = head.readUInt32LE(12);
    if (jsonLength > headerPickleSize) throw new Error('not an asar archive');
    const json = Buffer.alloc(jsonLength);
    readSync(fd, json, 0, jsonLength, 16);
    return JSON.parse(json.toString('utf8')) as AsarNode;
  } finally {
    closeSync(fd);
  }
}

export function listAsar(file: string): AsarEntry[] {
  const out: AsarEntry[] = [];
  const walk = (node: AsarNode, prefix: string) => {
    for (const [name, child] of Object.entries(node.files ?? {})) {
      const path = prefix ? `${prefix}/${name}` : name;
      if (child.files) walk(child, path);
      else out.push({ path, size: child.size ?? 0, unpacked: child.unpacked === true });
    }
  };
  walk(readAsarHeader(file), '');
  return out;
}

/** The bytes of one packed (not unpacked) file. */
export function readAsarFile(file: string, path: string): Buffer {
  const fd = openSync(file, 'r');
  try {
    const head = Buffer.alloc(8);
    readSync(fd, head, 0, 8, 0);
    const base = 8 + head.readUInt32LE(4);
    let node: AsarNode | undefined = readAsarHeader(file);
    for (const part of path.split('/')) node = node?.files?.[part];
    if (!node || node.files || node.unpacked || node.offset === undefined)
      throw new Error(`${path} is not a packed file`);
    const out = Buffer.alloc(node.size ?? 0);
    readSync(fd, out, 0, out.length, base + Number(node.offset));
    return out;
  } finally {
    closeSync(fd);
  }
}
