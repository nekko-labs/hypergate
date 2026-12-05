// Remove the Authenticode signature from a Windows PE file, in place.
//
// The SEA build copies the official node.exe, which is signed, and then
// injects the daemon into it. Injecting into a signed binary leaves a
// certificate table that no longer matches the image, and SignTool then
// refuses the file outright (0x800700C1, "bad exe format"), so release signing
// fails. `signtool remove /s` does this job but only exists where a Windows SDK
// is on PATH, which GitHub's runners do not give you. The format is simple
// enough to handle here: the signature is the certificate table at the end of
// the file, located by data directory entry 4 (IMAGE_DIRECTORY_ENTRY_SECURITY),
// whose address is a file offset rather than an RVA.
//
// Returns true when a signature was removed, false when there was none.
import { readFileSync, writeFileSync } from 'node:fs';

const SECURITY_DIRECTORY = 4;

export function stripAuthenticode(file) {
  const buf = readFileSync(file);
  if (buf.readUInt16LE(0) !== 0x5a4d) throw new Error(`${file} is not a PE file (no MZ header)`);
  const pe = buf.readUInt32LE(0x3c);
  if (buf.readUInt32LE(pe) !== 0x00004550) throw new Error(`${file} is not a PE file (no PE signature)`);

  const optional = pe + 4 + 20; // PE signature, then the 20-byte COFF header
  const magic = buf.readUInt16LE(optional);
  const directories =
    magic === 0x20b ? optional + 112 : magic === 0x10b ? optional + 96 : undefined;
  if (directories === undefined) throw new Error(`${file} has an unknown optional header (0x${magic.toString(16)})`);
  const entry = directories + SECURITY_DIRECTORY * 8;
  const offset = buf.readUInt32LE(entry);
  const size = buf.readUInt32LE(entry + 4);
  if (offset === 0 || size === 0) return false;

  // The table must be the last thing in the file (padded to 8 bytes). Anything
  // after it would be lost by truncating, so refuse rather than guess.
  if (offset + size > buf.length || buf.length - (offset + size) >= 8) {
    throw new Error(`${file}: certificate table at ${offset}+${size} is not at the end of the file`);
  }
  buf.writeUInt32LE(0, entry);
  buf.writeUInt32LE(0, entry + 4);
  buf.writeUInt32LE(0, optional + 64); // CheckSum: covered the old table; 0 is valid for user-mode images
  writeFileSync(file, buf.subarray(0, offset));
  return true;
}
