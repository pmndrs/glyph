// Generated from Rust compiler layout facts. Do not edit.
export const fontBakerAbi = {
  "endianness": "little",
  "functions": {
    "allocate": {
      "export": "pmndrs_font_baker_alloc",
      "parameters": [
        "byteLength"
      ],
      "result": "pointer"
    },
    "bake": {
      "export": "pmndrs_font_baker_bake",
      "parameters": [
        "sourcePointer",
        "sourceByteLength",
        "descriptorPointer",
        "descriptorByteLength"
      ],
      "result": "responsePointer"
    },
    "checkProgram": {
      "export": "pmndrs_font_baker_check_program",
      "parameters": [
        "programPointer",
        "programByteLength",
        "ascender",
        "descender",
        "lineGap"
      ],
      "result": "accepted"
    },
    "deallocate": {
      "export": "pmndrs_font_baker_dealloc",
      "parameters": [
        "pointer",
        "byteLength"
      ]
    },
    "glyphOutline": {
      "export": "pmndrs_font_baker_glyph_outline",
      "parameters": [
        "sfntPointer",
        "sfntByteLength",
        "glyphId"
      ],
      "result": "status"
    },
    "glyphOutlineLength": {
      "export": "pmndrs_font_baker_glyph_outline_len",
      "parameters": [],
      "result": "byteLength"
    },
    "glyphOutlinePointer": {
      "export": "pmndrs_font_baker_glyph_outline_ptr",
      "parameters": [],
      "result": "pointer"
    },
    "inspect": {
      "export": "pmndrs_font_baker_inspect",
      "parameters": [
        "sourcePointer",
        "sourceByteLength",
        "descriptorPointer",
        "descriptorByteLength"
      ],
      "result": "responsePointer"
    },
    "prepare": {
      "export": "pmndrs_font_baker_prepare",
      "parameters": [
        "sourcePointer",
        "sourceByteLength",
        "selectionPointer",
        "selectionByteLength"
      ],
      "result": "responsePointer"
    },
    "responseByteLength": {
      "export": "pmndrs_font_baker_result_len",
      "parameters": [],
      "result": "byteLength"
    }
  },
  "glyphOutline": {
    "invalidFont": 2,
    "invalidRequest": 6,
    "ok": 0,
    "outOfMemory": 7
  },
  "memory": "memory",
  "name": "pmndrs-glyph-font-baker",
  "pointerWidth": 32,
  "response": {
    "artifactByteLengthOffset": 12,
    "headerAlignment": 4,
    "headerByteLength": 16,
    "magic": "PFB0",
    "magicOffset": 0,
    "metadataByteLengthOffset": 8,
    "payloadOffset": 16,
    "statusOffset": 4,
    "successStatus": 0
  },
  "version": 0,
  "versions": {
    "baker": "0.0.0",
    "binaryen": "129.0.0",
    "fontFormat": 0,
    "gltfSchemaRevision": "77b44be7bef26e01fb0b140e3d5bb1716421c5e9",
    "gltfSpec": "2.0",
    "gltfValidator": "2.0.0-dev.3.10",
    "harfbuzzReference": "15.2.0",
    "unicode": "17.0.0"
  }
} as const

export type FontBakerAbi = typeof fontBakerAbi
