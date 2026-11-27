// Reader for Unix `ar` archives (the container of a .deb). Members are located, not
// extracted to disk: callers read the bytes they need.
import { ConvertError } from '../../../shared/jobs.ts';

export interface ArMember {
  name: string;
  offset: number;
  size: number;
}

const MAGIC = '!<arch>\n';

export function readArMembers(data: Buffer): ArMember[] {
  if (data.length < 8 || data.toString('latin1', 0, 8) !== MAGIC) {
    throw new ConvertError('input-corrupt', 'The package is not an ar archive.');
  }
  const members: ArMember[] = [];
  let longNames: Buffer | null = null;
  let pos = 8;
  while (pos < data.length) {
    if (pos + 60 > data.length)
      throw new ConvertError('input-corrupt', 'The package ends inside a header.');
    const header = data.toString('latin1', pos, pos + 60);
    if (header.slice(58, 60) !== '`\n')
      throw new ConvertError('input-corrupt', 'The package has a damaged header.');
    let name = header.slice(0, 16).trimEnd();
    const size = Number.parseInt(header.slice(48, 58).trim(), 10);
    if (!Number.isFinite(size) || size < 0)
      throw new ConvertError('input-corrupt', 'The package has a bad member size.');
    let start = pos + 60;
    let length = size;
    if (start + size > data.length)
      throw new ConvertError('input-corrupt', 'A package member runs past the end of the file.');
    if (name.startsWith('#1/')) {
      // BSD: the name is the first N bytes of the member's data.
      const n = Number.parseInt(name.slice(3), 10);
      if (!Number.isFinite(n) || n > size)
        throw new ConvertError('input-corrupt', 'Bad long member name.');
      name = data.toString('utf8', start, start + n).replace(/\0+$/, '');
      start += n;
      length -= n;
    } else if (name === '//') {
      longNames = data.subarray(start, start + size);
      pos = start + size + (size % 2);
      continue;
    } else if (/^\/\d+$/.test(name)) {
      // GNU: an offset into the "//" name table, terminated by "/\n".
      const off = Number(name.slice(1));
      if (!longNames || off >= longNames.length)
        throw new ConvertError('input-corrupt', 'Bad long member name.');
      const end = longNames.indexOf('/\n', off);
      name = longNames.toString('utf8', off, end < 0 ? longNames.length : end);
    } else if (name.endsWith('/') && name !== '/') {
      name = name.slice(0, -1);
    }
    if (name !== '/' && name !== '') members.push({ name, offset: start, size: length });
    pos = pos + 60 + size + (size % 2);
  }
  return members;
}
