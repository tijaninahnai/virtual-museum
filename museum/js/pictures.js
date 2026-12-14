/* Pictures are named  <room>_<number>_<title>  with underscores, for example airport_3_castle.jpg.
   The room word decides the room, the number decides the order of the frames, and the rest is the title.
   The number and the room word can come in either order, and room names that have an underscore
   (tumpak_sewu, north_gallery) are read as one word. */

const ROOM_WORDS = {
  airport: 'terminal', terminal: 'terminal',
  bromo: 'bromo',
  ijen: 'ijen', kawah: 'ijen',
  tumpak: 'tumpak', sewu: 'tumpak', tumpaksewu: 'tumpak',
  barelang: 'barelang', bridge: 'barelang',
  north: 'north-gallery', gallery: 'north-gallery', northgallery: 'north-gallery',
  mall: 'mall', shopping: 'mall', cinema: 'mall', bowling: 'mall',
  ice: 'ice-rink', rink: 'ice-rink', piste: 'ice-rink',
};

export function parsePicture(file) {
  const base = file.replace(/\.[a-z0-9]+$/i, '').toLowerCase()
    .replace(/tumpak_sewu/g, 'tumpaksewu')
    .replace(/north_gallery/g, 'northgallery');
  let room = null;
  let number = null;
  const title = [];
  for (const word of base.split('_').filter(Boolean)) {
    if (room === null && ROOM_WORDS[word]) room = ROOM_WORDS[word];
    else if (number === null && /^\d+$/.test(word)) number = Number(word);
    else title.push(word);
  }
  return { file, room, number, title: title.join(' ') };
}

/* Frames are filled in the order of their numbers. A gap in the numbers closes up (the pictures shift up),
   a picture without a number takes the next free frame, and a picture that finds no frame is left over. */
export function assignFrames(pictures, frames) {
  const numbered = pictures.filter((p) => p.number !== null).sort((a, b) => a.number - b.number);
  const unnumbered = pictures.filter((p) => p.number === null);
  const ordered = [...numbered, ...unnumbered];
  const placed = frames.map((_, i) => ordered[i] ?? null);
  return { placed, leftover: ordered.slice(frames.length) };
}
