import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

import { compileCodec, id } from '../../dist/config/codec.js';
import { textShaperAbi } from '../../dist/generated/text-shaper-abi.js';

const codec = textShaperAbi.codec;
const { batchFields, opcodes } = codec;
const PRIMARY_TECHNIQUE_ID = id.technique('test.codec-preflight/primary');
const SECONDARY_TECHNIQUE_ID = id.technique('test.codec-preflight/secondary');
const PRIMARY_PROGRAM_ID = id.program('test.codec-preflight/primary', 'test');
const SECONDARY_PROGRAM_ID = id.program('test.codec-preflight/secondary', 'test');
const F32_BUFFER_ID = id.buffer('test.codec-preflight/f32');
const U16_BUFFER_ID = id.buffer('test.codec-preflight/u16');
const U32_BUFFER_ID = id.buffer('test.codec-preflight/u32');
const SECONDARY_BUFFER_ID = id.buffer('test.codec-preflight/secondary-u32');
const OVERRIDE_BUFFER_ID = id.buffer('test.codec-preflight/override-u32');
const UNKNOWN_BUFFER_ID = id.buffer('test.codec-preflight/unknown');

function capabilitySet(overrides = {}) {
  return {
    capabilities: ['storage-buffers', 'ordered-direct'],
    maxBufferBytes: 0xfe_dc_ba_98,
    updateAlignment: 256,
    coalesceGapBytes: 4096,
    rangeCallPenaltyBytes: 512,
    maxBuffersPerDraw: 16,
    maxResourcesPerDraw: 1234,
    maxIndirectDraws: 0,
    fragmentationBudget: 88,
    wholeBufferThresholdBasisPoints: 7500,
    ...overrides,
  };
}

// Straight-line body covering every opcode family and every output lane exactly once.
const FULL_OPERATIONS = [
  { opcode: opcodes.loadF32, target: 0, operand0: 0 },
  { opcode: opcodes.loadF32, target: 1, operand0: 1 },
  { opcode: opcodes.constantF32, target: 2, immediate0: 0x3fc0_0000 },
  { opcode: opcodes.subtractF32, target: 3, operand0: 0, operand1: 1 },
  { opcode: opcodes.constantU32, target: 4, immediate0: 42 },
  { opcode: opcodes.lessThanF32, target: 5, operand0: 0, operand1: 1 },
  { opcode: opcodes.selectF32, target: 6, operand0: 5, operand1: 3, immediate0: 2 },
  { opcode: opcodes.convertU32ToF32, target: 7, operand0: 4 },
  { opcode: opcodes.multiplyF32, target: 8, operand0: 7, operand1: 6 },
  { opcode: opcodes.addF32, target: 9, operand0: 3, operand1: 8 },
  { opcode: opcodes.loadU32, target: 10, operand0: 0 },
  { opcode: opcodes.constantU32, target: 11, immediate0: 0xffff_ffff },
  { opcode: opcodes.storeF32, operand0: 0, operand1: 0, immediate0: F32_BUFFER_ID },
  { opcode: opcodes.storeF32, operand0: 1, operand1: 1, immediate0: F32_BUFFER_ID },
  { opcode: opcodes.storeF32, operand0: 9, operand1: 2, immediate0: F32_BUFFER_ID },
  { opcode: opcodes.storeF32, operand0: 3, operand1: 3, immediate0: F32_BUFFER_ID },
  { opcode: opcodes.storeU32, operand0: 11, operand1: 0, immediate0: U32_BUFFER_ID },
  { opcode: opcodes.storeU16, operand0: 4, operand1: 0, immediate0: U16_BUFFER_ID },
  { opcode: opcodes.storeU16, operand0: 10, operand1: 1, immediate0: U16_BUFFER_ID },
];

/** One descriptor that is valid under every mirrored engine rule. */
function fullDescriptor() {
  const capabilities = capabilitySet();
  return {
    capabilitySets: [capabilities],
    programs: [
      {
        techniqueId: PRIMARY_TECHNIQUE_ID,
        programId: PRIMARY_PROGRAM_ID,
        capabilitySet: capabilities,
        primitiveKind: 'decoration',
        resourceKindMask: 0x13_57_9b_df,
        semanticViewMask: 3,
        storageKeyMask: batchFields.technique | batchFields.resource | batchFields.program | batchFields.depth,
        drawKeyMask: 255,
        paintCapabilities: 12,
        compositingCapabilities: 34,
        variant: 0xffff,
        f32InputCount: 2,
        u32InputCount: 2,
        inputs: [
          { scope: 'semantic', field: 200 },
          { scope: 'strike', field: 255 },
          { scope: 'glyph', field: 9 },
          { scope: 'resource', field: 10 },
        ],
        buffers: [
          {
            id: F32_BUFFER_ID,
            scalar: 'f32',
            vectorWidth: 4,
            alignment: 16,
            stride: 64,
            usage: 7,
            capacityClass: 3,
          },
          { id: U16_BUFFER_ID, scalar: 'u16', vectorWidth: 2 },
          { id: U32_BUFFER_ID, scalar: 'u32', vectorWidth: 1 },
        ],
        operations: FULL_OPERATIONS.map((operation) => ({ ...operation })),
      },
      {
        techniqueId: SECONDARY_TECHNIQUE_ID,
        programId: SECONDARY_PROGRAM_ID,
        f32InputCount: 0,
        u32InputCount: 1,
        inputs: [{ scope: 'glyph', field: 200 }],
        storageKeyMask: batchFields.technique | batchFields.resource | batchFields.program | batchFields.depth,
        drawKeyMask:
          batchFields.technique | batchFields.resource | batchFields.program | batchFields.depth | batchFields.order,
        buffers: [{ id: SECONDARY_BUFFER_ID, scalar: 'u32', vectorWidth: 1 }],
        operations: [
          { opcode: opcodes.loadU32, target: 0, operand0: 0 },
          { opcode: opcodes.storeU32, operand0: 0, operand1: 0, immediate0: SECONDARY_BUFFER_ID },
        ],
      },
    ],
  };
}

function oneBufferProgram(programId, overrides = {}) {
  return {
    ...structuredClone(fullDescriptor().programs[1]),
    programId,
    ...overrides,
  };
}

function twoBufferProgram(programId, overrides = {}) {
  const program = oneBufferProgram(programId, overrides);
  program.u32InputCount = 2;
  program.inputs.push({ scope: 'glyph', field: 201 });
  program.buffers.push({ id: OVERRIDE_BUFFER_ID, scalar: 'u32', vectorWidth: 1 });
  program.operations.push(
    { opcode: opcodes.loadU32, target: 1, operand0: 1 },
    { opcode: opcodes.storeU32, operand0: 1, operand1: 0, immediate0: OVERRIDE_BUFFER_ID },
  );
  return program;
}

test('buffer ids collide only within one program', () => {
  const descriptor = fullDescriptor();
  descriptor.programs[1].buffers = [{ id: F32_BUFFER_ID, scalar: 'u32', vectorWidth: 1 }];
  descriptor.programs[1].operations[1].immediate0 = F32_BUFFER_ID;
  assert.doesNotThrow(() => compileCodec(descriptor));

  const colliding = fullDescriptor();
  colliding.programs[0].buffers[1].id = F32_BUFFER_ID;
  assert.throws(() => compileCodec(colliding), new RegExp(`repeats buffer id ${F32_BUFFER_ID} within a program`));
});

test('compiler rejects malformed descriptor shapes at its call boundary', () => {
  assert.throws(() => compileCodec(null), /descriptor needs an object/);
  assert.throws(() => compileCodec({ capabilitySets: {}, programs: [] }), /capabilitySets needs an array/);
  assert.throws(() => compileCodec({ capabilitySets: [], programs: {} }), /programs needs an array/);
  assert.throws(() => compileCodec({ capabilitySets: [null], programs: [] }), /capability set 0 needs an object/);
  assert.throws(
    () => compileCodec({ capabilitySets: [capabilitySet()], programs: [null] }),
    /program 0 needs an object/,
  );
  for (const field of ['inputs', 'buffers', 'operations']) {
    const descriptor = fullDescriptor();
    descriptor.programs[0][field] = {};
    assert.throws(() => compileCodec(descriptor), new RegExp(`program 0 ${field} needs an array`));
  }
  const descriptor = fullDescriptor();
  descriptor.programs[0].operations[0] = null;
  assert.throws(() => compileCodec(descriptor), /program 0 operation 0 needs an object/);
});

/** Each case mutates a valid descriptor into one specific preflight rejection. */
const numericRejections = [
  ['a negative u8 input count', (d) => (d.programs[0].f32InputCount = -1), /f32 input count needs a u8/],
  ['an overflowing u8 input count', (d) => (d.programs[0].f32InputCount = 256), /f32 input count needs a u8/],
  ['a NaN u8 input count', (d) => (d.programs[0].u32InputCount = Number.NaN), /u32 input count needs a u8/],
  [
    'an infinite u8 input count',
    (d) => (d.programs[0].u32InputCount = Number.NEGATIVE_INFINITY),
    /u32 input count needs a u8/,
  ],
  ['a fractional opcode', (d) => (d.programs[0].operations[0].opcode = 0.5), /operation 0 opcode needs a u8/],
  ['an overflowing target', (d) => (d.programs[0].operations[0].target = 256), /operation 0 target needs a u8/],
  ['an overflowing input field', (d) => (d.programs[0].inputs[0].field = 256), /input 0 field needs a u8/],
  ['an unknown buffer scalar', (d) => (d.programs[0].buffers[0].scalar = 'i32'), /scalar is not f32, u32, or u16/],
  [
    'a negative buffer vectorWidth',
    (d) => (d.programs[0].buffers[0].vectorWidth = -1),
    /buffer 0 vectorWidth needs a u8/,
  ],
  ['an overflowing variant', (d) => (d.programs[0].variant = 65536), /variant needs a u16/],
  ['a negative variant', (d) => (d.programs[0].variant = -1), /variant needs a u16/],
  [
    'an overflowing draw capacity',
    (d) => (d.capabilitySets[0].maxBuffersPerDraw = 65536),
    /maxBuffersPerDraw needs a u16/,
  ],
  [
    'a fractional buffer id',
    (d) => (d.programs[0].buffers[0].id = 1.5),
    /buffer 0 id must come from id\.buffer\(name\)/,
  ],
  [
    'an infinite stride',
    (d) => (d.programs[0].buffers[0].stride = Number.POSITIVE_INFINITY),
    /buffer 0 stride needs a u16/,
  ],
  [
    'a NaN capacityClass',
    (d) => (d.programs[0].buffers[1].capacityClass = Number.NaN),
    /buffer 1 capacityClass needs a u16/,
  ],
  [
    'an unknown primitiveKind',
    (d) => (d.programs[0].primitiveKind = 'mesh'),
    /primitiveKind is not glyph or decoration/,
  ],
  [
    'an overflowing per-program input count',
    (d) => (d.programs[1].inputs = Array.from({ length: 65537 }, () => ({ scope: 'semantic', field: 0 }))),
    /input count needs a u16/,
  ],
  [
    'an overflowing maxBufferBytes',
    (d) => (d.capabilitySets[0].maxBufferBytes = 2 ** 32),
    /maxBufferBytes needs a u32/,
  ],
  ['a fractional updateAlignment', (d) => (d.capabilitySets[0].updateAlignment = 0.25), /updateAlignment needs a u32/],
  [
    'an infinite resourceKindMask',
    (d) => (d.programs[0].resourceKindMask = Number.POSITIVE_INFINITY),
    /resourceKindMask needs a u32/,
  ],
  ['a NaN drawKeyMask', (d) => (d.programs[0].drawKeyMask = Number.NaN), /drawKeyMask needs a u32/],
  ['negative paintCapabilities', (d) => (d.programs[0].paintCapabilities = -1), /paintCapabilities needs a u32/],
  [
    'an overflowing compositingCapabilities',
    (d) => (d.programs[0].compositingCapabilities = 2 ** 32),
    /compositingCapabilities needs a u32/,
  ],
  ['a negative buffer usage', (d) => (d.programs[0].buffers[0].usage = -1), /buffer 0 usage needs a u32/],
  [
    'an overflowing immediate0',
    (d) => (d.programs[0].operations[11].immediate0 = 2 ** 32),
    /operation 11 immediate0 needs a u32/,
  ],
  [
    'a fractional immediate1',
    (d) => (d.programs[0].operations[0].immediate1 = 1.5),
    /operation 0 immediate1 needs a u32/,
  ],
  [
    'a NaN immediate2',
    (d) => (d.programs[0].operations[0].immediate2 = Number.NaN),
    /operation 0 immediate2 needs a u32/,
  ],
];

for (const [name, mutate, pattern] of numericRejections) {
  test(`preflight rejects ${name}`, () => {
    const descriptor = fullDescriptor();
    mutate(descriptor);
    assert.throws(() => compileCodec(descriptor), pattern);
  });
}

test('preflight rejects unknown and inherited input scope keys before indexing the ABI', () => {
  for (const scope of ['bogus', 'toString', 'constructor', 99, undefined]) {
    const descriptor = fullDescriptor();
    descriptor.programs[0].inputs[0].scope = scope;
    assert.throws(
      () => compileCodec(descriptor),
      (error) => error instanceof TypeError && /input 0 scope .* is not a codec input scope/.test(error.message),
    );
  }
});

test('preflight rejects equivalent capability sets', () => {
  const descriptor = fullDescriptor();
  descriptor.capabilitySets.push({ ...descriptor.capabilitySets[0] });
  assert.throws(() => compileCodec(descriptor), /repeats an equivalent capability set/);
});

test('preflight rejects a program referencing an undeclared capability set', () => {
  const descriptor = fullDescriptor();
  descriptor.programs[0].capabilitySet = capabilitySet({ maxBufferBytes: 0xfe_dc_ba_97 });
  assert.throws(() => compileCodec(descriptor), /references an undeclared capability set/);
});

test('preflight rejects a repeated technique, capability set, and variant', () => {
  const descriptor = fullDescriptor();
  Object.assign(descriptor.programs[1], {
    techniqueId: PRIMARY_TECHNIQUE_ID,
    capabilitySet: descriptor.capabilitySets[0],
    variant: 0xffff,
  });
  assert.throws(() => compileCodec(descriptor), /repeats a technique, capability set, and program variant/);
});

test('preflight checks each glyph program only against capability sets that resolve to it', () => {
  const narrow = capabilitySet({ maxBuffersPerDraw: 1 });
  const wide = capabilitySet({ maxBuffersPerDraw: 2 });
  const wildcard = twoBufferProgram(PRIMARY_PROGRAM_ID);
  const narrowOverride = oneBufferProgram(SECONDARY_PROGRAM_ID, { capabilitySet: narrow });
  assert.doesNotThrow(() => compileCodec({ capabilitySets: [narrow, wide], programs: [wildcard, narrowOverride] }));

  const narrowProgram = oneBufferProgram(PRIMARY_PROGRAM_ID, { capabilitySet: narrow });
  const wideProgram = twoBufferProgram(SECONDARY_PROGRAM_ID, { capabilitySet: wide });
  assert.doesNotThrow(() => compileCodec({ capabilitySets: [narrow, wide], programs: [narrowProgram, wideProgram] }));

  const overLimitWildcard = twoBufferProgram(PRIMARY_PROGRAM_ID);
  assert.throws(
    () => compileCodec({ capabilitySets: [narrow, wide], programs: [overLimitWildcard] }),
    /declares 2 buffers but codec capability set 0 binds at most 1 per draw/,
  );

  const fallback = oneBufferProgram(PRIMARY_PROGRAM_ID);
  const overLimitSpecific = twoBufferProgram(SECONDARY_PROGRAM_ID, { capabilitySet: narrow });
  assert.throws(
    () => compileCodec({ capabilitySets: [narrow, wide], programs: [fallback, overLimitSpecific] }),
    /declares 2 buffers but codec capability set 0 binds at most 1 per draw/,
  );
});

test('preflight follows first-match decoration selection order', () => {
  const narrow = capabilitySet({ maxBuffersPerDraw: 1 });
  const wide = capabilitySet({ maxBuffersPerDraw: 2 });
  const wildcard = twoBufferProgram(PRIMARY_PROGRAM_ID, { primitiveKind: 'decoration', resourceKindMask: 0 });
  const narrowProgram = oneBufferProgram(SECONDARY_PROGRAM_ID, {
    capabilitySet: narrow,
    primitiveKind: 'decoration',
    resourceKindMask: 0,
  });

  assert.throws(
    () => compileCodec({ capabilitySets: [narrow, wide], programs: [wildcard, narrowProgram] }),
    /declares 2 buffers but codec capability set 0 binds at most 1 per draw/,
  );
  assert.doesNotThrow(() => compileCodec({ capabilitySets: [narrow, wide], programs: [narrowProgram, wildcard] }));
});

/** The engine checks none of this again: a case missing here is a codec that traps in the engine. */
const semanticRejections = [
  ['empty capability sets', (d) => (d.capabilitySets = []), /declares no capability sets/],
  [
    'more than eight capability sets',
    (d) =>
      (d.capabilitySets = Array.from({ length: 9 }, (_, index) => capabilitySet({ maxBufferBytes: 1024 + index }))),
    /more than 8 capability sets/,
  ],
  [
    'unknown capability names',
    (d) => d.capabilitySets[0].capabilities.push('unbounded-magic'),
    /not a known codec capability/,
  ],
  [
    'capabilities without ordered storage',
    (d) => (d.capabilitySets[0].capabilities = ['storage-buffers']),
    /does not support ordered storage/,
  ],
  ['zero max buffer bytes', (d) => (d.capabilitySets[0].maxBufferBytes = 0), /limits need nonzero capacity/],
  [
    'a program declaring more buffers than one draw binds',
    (d) => (d.capabilitySets[0].maxBuffersPerDraw = 2),
    /program \d+ declares 3 buffers but codec capability set 0 binds at most 2 per draw/,
  ],
  [
    'buffers per draw beyond the program maximum',
    (d) => (d.capabilitySets[0].maxBuffersPerDraw = 17),
    /limits need nonzero capacity/,
  ],
  ['zero resources per draw', (d) => (d.capabilitySets[0].maxResourcesPerDraw = 0), /limits need nonzero capacity/],
  ['a zero fragmentation budget', (d) => (d.capabilitySets[0].fragmentationBudget = 0), /limits need nonzero capacity/],
  ['a non-power-of-two update alignment', (d) => (d.capabilitySets[0].updateAlignment = 3), /power of two up to 256/],
  ['an oversized update alignment', (d) => (d.capabilitySets[0].updateAlignment = 512), /power of two up to 256/],
  [
    'coalescing gaps beyond the buffer budget',
    (d) => (d.capabilitySets[0].coalesceGapBytes = d.capabilitySets[0].maxBufferBytes + 1),
    /upload cost model exceeds/,
  ],
  [
    'range call penalties beyond the buffer budget',
    (d) => (d.capabilitySets[0].rangeCallPenaltyBytes = d.capabilitySets[0].maxBufferBytes + 1),
    /upload cost model exceeds/,
  ],
  [
    'basis points above one hundred percent',
    (d) => (d.capabilitySets[0].wholeBufferThresholdBasisPoints = 10001),
    /upload cost model exceeds/,
  ],
  ['zero basis points', (d) => (d.capabilitySets[0].wholeBufferThresholdBasisPoints = 0), /upload cost model exceeds/],
  [
    'the indirect capability without an indirect limit',
    (d) => (d.capabilitySets[0].capabilities.push('indirect-draws'), (d.capabilitySets[0].maxIndirectDraws = 0)),
    /pair the indirect-draw flag/,
  ],
  [
    'an indirect limit without the indirect capability',
    (d) => (d.capabilitySets[0].maxIndirectDraws = 5),
    /pair the indirect-draw flag/,
  ],
  ['an empty program list', (d) => (d.programs = []), /declares no programs/],
  [
    'more than thirty-two programs',
    (d) =>
      (d.programs = Array.from({ length: 33 }, (_, index) => ({
        ...d.programs[1],
        techniqueId: id.technique(`test.codec-preflight/many/${index}`),
        programId: id.program(`test.codec-preflight/many/${index}`, 'test'),
        buffers: [...d.programs[1].buffers],
        operations: [...d.programs[1].operations],
        inputs: [...d.programs[1].inputs],
      }))),
    /more than 32 programs/,
  ],
  [
    'glyph records without resource kinds',
    (d) => ((d.programs[0].resourceKindMask = 0), (d.programs[0].primitiveKind = 'glyph')),
    /accepts no resource kinds/,
  ],
  ['an unsupported primitive kind', (d) => (d.programs[0].primitiveKind = 'mesh'), /not glyph or decoration/],
  [
    'storage keys missing a required batch field',
    (d) => (d.programs[0].storageKeyMask = batchFields.technique | batchFields.program),
    /key masks miss a required batch field/,
  ],
  [
    'storage keys carrying the draw-order bit',
    (d) => (d.programs[0].storageKeyMask |= batchFields.order),
    /key masks miss a required batch field/,
  ],
  [
    'draw keys missing the order bit',
    (d) => (d.programs[0].drawKeyMask &= ~batchFields.order),
    /key masks miss a required batch field/,
  ],
  [
    'draw keys carrying an unknown batch bit',
    (d) => (d.programs[0].drawKeyMask |= 1 << 8),
    /key masks miss a required batch field/,
  ],
  [
    'a declared capability set no program references',
    (d) => (
      d.capabilitySets.push(capabilitySet({ maxBufferBytes: 0xfe_dc_ba_97 })),
      d.programs.forEach((program) => (program.capabilitySet = d.capabilitySets[0]))
    ),
    /referenced by no program/,
  ],
  ['input counts beyond the register file', (d) => (d.programs[0].f32InputCount = 33), /register file/],
  [
    'an input table shorter than its declared counts',
    (d) => d.programs[0].inputs.pop(),
    /input table length must equal/,
  ],
  ['a program without buffers', (d) => (d.programs[1].buffers = []), /declares no buffers/],
  [
    'more than sixteen buffers',
    (d) =>
      (d.programs[1].buffers = Array.from({ length: 17 }, (_, index) => ({
        id: id.buffer(`test.codec-preflight/many/${index}`),
        scalar: 'u32',
        vectorWidth: 1,
      }))),
    /more than 16 buffers/,
  ],
  ['a zero buffer id', (d) => (d.programs[1].buffers[0].id = 0), /buffer 0 id must come from id\.buffer\(name\)/],
  ['a zero vector width', (d) => (d.programs[1].buffers[0].vectorWidth = 0), /vectorWidth needs 1\.\.4/],
  ['a five-lane vector width', (d) => (d.programs[0].buffers[0].vectorWidth = 5), /vectorWidth needs 1\.\.4/],
  [
    'a non-power-of-two buffer alignment',
    (d) => (d.programs[0].buffers[0].alignment = 3),
    /alignment needs a power of two/,
  ],
  [
    'an oversized buffer alignment',
    (d) => (d.programs[0].buffers[0].alignment = 512),
    /alignment needs a power of two/,
  ],
  ['a stride below the packed lanes', (d) => (d.programs[0].buffers[0].stride = 12), /stride fits every lane/],
  ['a stride unaligned to its alignment', (d) => (d.programs[0].buffers[0].stride = 63), /stride fits every lane/],
  ['zero buffer usage', (d) => (d.programs[0].buffers[0].usage = 0), /usage needs copyDst/],
  [
    'buffer usage without copy destination',
    (d) => (d.programs[0].buffers[0].usage = codec.bufferUsage.vertex),
    /usage needs copyDst/,
  ],
  ['unknown buffer usage bits', (d) => (d.programs[0].buffers[0].usage = 7 + 2 ** 31), /usage needs copyDst/],
  ['a zero capacity class', (d) => (d.programs[1].buffers[0].capacityClass = 0), /capacityClass needs a nonzero class/],
  ['an unknown scalar type', (d) => (d.programs[1].buffers[0].scalar = 'i32'), /not f32, u32, or u16/],
  ['a program without operations', (d) => (d.programs[1].operations = []), /declares no operations/],
  [
    'more than one hundred twenty-eight operations',
    (d) =>
      (d.programs[1].operations = Array.from({ length: 129 }, () => ({
        opcode: opcodes.constantU32,
        target: 0,
        immediate0: 1,
      }))),
    /more than 128 operations/,
  ],
  [
    'stores reading a register never written',
    (d) => (d.programs[0].operations[15].operand0 = 30),
    /before it is written/,
  ],
  ['arithmetic mixing register types', (d) => (d.programs[0].operations[9].operand1 = 4), /holds the other wire type/],
  ['targets beyond the register file', (d) => (d.programs[0].operations[4].target = 32), /beyond the register file/],
  [
    'f32 loads beyond the declared count',
    (d) => (d.programs[0].operations[1].operand0 = 2),
    /loads an f32 input beyond the declared count/,
  ],
  [
    'u32 loads beyond the declared count',
    (d) => (d.programs[1].operations[0].operand0 = 1),
    /loads a u32 input beyond the declared count/,
  ],
  [
    'an operand that its opcode does not use',
    (d) => (d.programs[0].operations[0].operand1 = 1),
    /sets operand1, which its opcode does not use/,
  ],
  ['a NaN f32 constant', (d) => (d.programs[0].operations[2].immediate0 = 0x7fc0_0000), /not a finite f32/],
  ['an infinite f32 constant', (d) => (d.programs[0].operations[2].immediate0 = 0x7f80_0000), /not a finite f32/],
  [
    'stores into an undeclared buffer',
    (d) => (d.programs[0].operations[12].immediate0 = UNKNOWN_BUFFER_ID),
    new RegExp(`undeclared buffer ${UNKNOWN_BUFFER_ID}`),
  ],
  [
    'u32 stores into an f32 buffer',
    (d) => (d.programs[0].operations[17].opcode = opcodes.storeU32),
    /stores .* lanes into a .* buffer/,
  ],
  [
    'store lanes beyond the buffer width',
    (d) => (d.programs[0].operations[12].operand1 = 4),
    /lane exceeds the buffer width/,
  ],
  [
    'two stores to one lane',
    (d) => (d.programs[0].operations[18].operand1 = 0),
    new RegExp(`writes buffer ${U16_BUFFER_ID} lane 0 twice`),
  ],
  [
    'a buffer with unwritten lanes',
    (d) => d.programs[0].operations.pop(),
    new RegExp(`leaves buffer ${U16_BUFFER_ID} lane.*unwritten|lanes unwritten`),
  ],
];

for (const [name, mutate, pattern] of semanticRejections) {
  test(`engine rules reject ${name}`, () => {
    const descriptor = fullDescriptor();
    mutate(descriptor);
    assert.throws(() => compileCodec(descriptor), pattern);
  });
}

/** Every place in a descriptor, as [holder, key]. */
function places(value, found = []) {
  if (value === null || typeof value !== 'object') return found;
  for (const key of Object.keys(value)) {
    found.push([value, key]);
    places(value[key], found);
  }
  return found;
}

test('the engine takes every damaged descriptor that the compiler lets through', async () => {
  const wasm = await readFile(new URL('../../dist/text-shaper.wasm', import.meta.url));
  const { exports } = (await WebAssembly.instantiate(wasm, {})).instance;
  const call = (name, ...values) => exports[textShaperAbi.functions[name]](...values);
  assert.equal(call('initialize'), textShaperAbi.status.ok);
  let state = 0x504f_4c59;
  const random = (limit) => {
    state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
    return Math.floor((state / 2 ** 32) * limit);
  };
  const numbers = [0, 1, 2, 3, 4, 15, 16, 17, 31, 32, 33, 128, 255, 256, 65535, 0x7fc0_0000, 0xffff_ffff];
  let taken = 0;
  for (let run = 0; run < 20_000; run += 1) {
    const descriptor = fullDescriptor();
    for (let left = 1 + random(3); left > 0; left -= 1) {
      const all = places(descriptor);
      if (all.length === 0) break;
      const [holder, key] = all[random(all.length)];
      if (Array.isArray(holder) && random(3) === 0) {
        if (random(2) === 0) holder.splice(key, 1);
        else holder.splice(key, 0, structuredClone(holder[random(holder.length)]));
      } else if (typeof holder[key] === 'number') {
        holder[key] = random(2) === 0 ? numbers[random(numbers.length)] : Math.max(0, holder[key] + random(3) - 1);
      } else if (typeof holder[key] === 'string') {
        holder[key] = ['f32', 'u32', 'u16', 'glyph', 'decoration', 'semantic', 'strike', 'resource'][random(8)];
      } else if (random(2) === 0) {
        delete holder[key];
      }
    }
    let bytes;
    try {
      bytes = compileCodec(descriptor);
    } catch {
      continue;
    }
    taken += 1;
    const pointer = call('allocate', bytes.byteLength);
    new Uint8Array(exports[textShaperAbi.memory].buffer, pointer, bytes.byteLength).set(bytes);
    assert.equal(
      call('registerCodec', 1, pointer, bytes.byteLength),
      textShaperAbi.status.ok,
      JSON.stringify(descriptor),
    );
    call('deallocate', pointer, bytes.byteLength);
    assert.equal(call('disposeCodec', 1), textShaperAbi.status.ok);
  }
  assert.ok(taken > 1000, `only ${taken} descriptors passed the compiler`);
});
