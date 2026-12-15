import { lstatSync } from "node:fs";
import { dirname } from "node:path";

const OTHERS_WRITE = 0o022;

function rootOnly(path: string, owner: number, file: boolean): boolean {
  try {
    const info = lstatSync(path);
    const kind = file ? info.isFile() : info.isDirectory();
    return kind && info.uid === owner && (info.mode & OTHERS_WRITE) === 0;
  } catch (error) {
    return file && (error as NodeJS.ErrnoException).code === "ENOENT";
  }
}

// The floor's off switch counts only where the session's user cannot create it: the file, when
// it exists, and its directory must be root's and writable by no one else.
export function trustedOffFile(path: string, owner = 0): boolean {
  return rootOnly(dirname(path), owner, false) && rootOnly(path, owner, true);
}
