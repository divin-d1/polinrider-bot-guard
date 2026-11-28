// Reads a .tar.gz archive in memory (GitHub's /tarball endpoint), so a first
// scan can check every file of a commit with one API request. Nothing is
// written to disk or executed. No dependencies: tar is a simple format.
import { gunzipSync } from 'node:zlib';

/**
 * @param {Buffer} gz  gzipped tar
 * @param {{ maxBytes?: number }} [opts] skip files larger than this
 * @returns {Map<string, Buffer>} path (without GitHub's top folder) -> content
 */
export function readTarGz(gz, { maxBytes = Infinity } = {}) {
  const tar = gunzipSync(gz);
  const files = new Map();
  let longName = null;
  for (let off = 0; off + 512 <= tar.length; ) {
    const header = tar.subarray(off, off + 512);
    if (header.every((b) => b === 0)) break; // end of archive
    const str = (start, len) => {
      const s = header.subarray(start, start + len);
      const end = s.indexOf(0);
      return s.subarray(0, end === -1 ? len : end).toString('utf8');
    };
    const size = parseInt(str(124, 12).trim() || '0', 8);
    const type = String.fromCharCode(header[156] || 48);
    const prefix = str(257, 6).startsWith('ustar') ? str(345, 155) : '';
    const data = tar.subarray(off + 512, off + 512 + size);
    off += 512 + Math.ceil(size / 512) * 512;

    if (type === 'x') {
      // pax header for the next entry; long paths come as "<len> path=<value>\n"
      const m = data.toString('utf8').match(/\d+ path=([^\n]*)\n/);
      longName = m ? m[1] : null;
      continue;
    }
    if (type === 'g' || type === 'L' || type === 'K') continue; // global pax / GNU long names (not used by GitHub)
    const name = longName ?? (prefix ? `${prefix}/${str(0, 100)}` : str(0, 100));
    longName = null;
    if (type !== '0' && type !== '\0') continue; // only regular files
    const path = name.split('/').slice(1).join('/'); // drop "<owner>-<repo>-<sha>/"
    if (path && size <= maxBytes) files.set(path, Buffer.from(data));
  }
  return files;
}
