/**
 * `font`, an SFNT whose `GPOS` is replaced by one the baker's subsetter refuses: a single adjustment that covers
 * glyphs 1 to 3 and holds one value. Shapers read it, so a bake can keep the font as it is.
 */
export function unpreparableFont(font) {
  const gpos = new Uint8Array(
    Uint16Array.of(
      ...[1, 0, 10, 30, 44], // version, ScriptList, FeatureList, LookupList
      ...[1, 0x4446, 0x4c54, 8, 4, 0], // DFLT and its default language system
      ...[0, 0xffff, 1, 0], // which has feature 0
      ...[1, 0x6b65, 0x726e, 8, 0, 1, 0], // kern, which has lookup 0
      ...[1, 4, 1, 0, 1, 8], // a single adjustment with one subtable
      ...[2, 10, 4, 1, 150], // format 2: x advances, one of them
      ...[1, 3, 1, 2, 3], // the coverage of three glyphs
    ).buffer,
  );
  const source = Buffer.from(font);
  const directory = Array.from({ length: source.readUInt16BE(4) }, (_, index) => 12 + 16 * index);
  const record = directory.find((at) => source.toString('latin1', at, at + 4) === 'GPOS');
  const result = Buffer.concat([source, Buffer.alloc(-source.length & 3), Buffer.from(gpos).swap16()]);
  result.writeUInt32BE(result.length - gpos.length, record + 8);
  result.writeUInt32BE(gpos.length, record + 12);
  return new Uint8Array(result);
}
