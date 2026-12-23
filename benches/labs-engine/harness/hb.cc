// HarfBuzz behind the interface of `src/lib.rs`, built as one unit with the library.
#include "harfbuzz.cc"

// The library turns this warning into an error for what follows it.
#pragma GCC diagnostic ignored "-Wmissing-prototypes"

#include <cstdint>
#include <cstdlib>
#include <vector>

namespace {
struct Out {
  std::vector<uint16_t> glyphs;
  std::vector<uint32_t> clusters;
  std::vector<uint8_t> flags;
  std::vector<int32_t> x_advances, x_offsets, y_offsets;
  explicit Out(size_t n) : glyphs(n), clusters(n), flags(n), x_advances(n), x_offsets(n), y_offsets(n) {}
};

struct Bench {
  hb_blob_t *blob;
  hb_face_t *face;
  hb_font_t *font;
  hb_buffer_t *buffer;
  hb_shape_plan_t *plan;
  hb_segment_properties_t properties;
  Out out;
};

size_t shape(Bench &b, const uint16_t *text, size_t units, size_t start, size_t end) {
  hb_buffer_clear_contents(b.buffer);
  hb_buffer_set_segment_properties(b.buffer, &b.properties);
  hb_buffer_set_cluster_level(b.buffer, HB_BUFFER_CLUSTER_LEVEL_MONOTONE_CHARACTERS);
  hb_buffer_set_flags(b.buffer, HB_BUFFER_FLAG_PRODUCE_UNSAFE_TO_CONCAT);
  hb_buffer_add_utf16(b.buffer, text, int(units), unsigned(start), int(end - start));
  if (!hb_shape_plan_execute(b.plan, b.font, b.buffer, nullptr, 0)) return 0;
  unsigned n;
  const hb_glyph_info_t *info = hb_buffer_get_glyph_infos(b.buffer, &n);
  const hb_glyph_position_t *at = hb_buffer_get_glyph_positions(b.buffer, &n);
  for (unsigned i = 0; i < n; i++) {
    b.out.glyphs[i] = uint16_t(info[i].codepoint);
    b.out.clusters[i] = info[i].cluster;
    b.out.flags[i] = uint8_t(hb_glyph_info_get_glyph_flags(&info[i]));
    b.out.x_advances[i] = at[i].x_advance;
    b.out.x_offsets[i] = at[i].x_offset;
    b.out.y_offsets[i] = at[i].y_offset;
  }
  return n;
}

void plan(Bench &b) {
  unsigned count;
  const int *coordinates = hb_font_get_var_coords_normalized(b.font, &count);
  if (b.plan) hb_shape_plan_destroy(b.plan);
  b.plan = hb_shape_plan_create_cached2(b.face, &b.properties, nullptr, 0, coordinates, count, nullptr);
}
}  // namespace

#define EXPORT extern "C" __attribute__((visibility("default")))

EXPORT void *reserve(size_t bytes) { return calloc(bytes / 4 + 1, 4); }

EXPORT Bench *create(const char *data, size_t length, uint32_t script, uint32_t rtl, size_t units) {
  hb_blob_t *blob = hb_blob_create(data, unsigned(length), HB_MEMORY_MODE_READONLY, nullptr, nullptr);
  hb_face_t *face = hb_face_create(blob, 0);
  if (hb_face_get_glyph_count(face) == 0) return nullptr;
  hb_segment_properties_t properties = HB_SEGMENT_PROPERTIES_DEFAULT;
  properties.direction = rtl ? HB_DIRECTION_RTL : HB_DIRECTION_LTR;
  properties.script = hb_script_from_iso15924_tag(script);
  auto *bench = new Bench{blob, face, hb_font_create(face), hb_buffer_create(), nullptr, properties, Out(units * 4 + 64)};
  plan(*bench);
  return bench;
}

EXPORT void destroy(Bench *b) {
  hb_shape_plan_destroy(b->plan);
  hb_buffer_destroy(b->buffer);
  hb_font_destroy(b->font);
  hb_face_destroy(b->face);
  hb_blob_destroy(b->blob);
  delete b;
}

EXPORT void place(Bench *b, uint32_t axis, float value) {
  hb_variation_t variation = {axis, value};
  hb_font_set_variations(b->font, &variation, 1);
  plan(*b);
}

EXPORT uint32_t run(Bench *b, const uint16_t *text, size_t units, size_t window) {
  uint32_t glyphs = 0;
  for (size_t start = 0; start < units;) {
    size_t end = start + window < units ? start + window : units;
    glyphs += uint32_t(shape(*b, text, units, start, end));
    start = end;
  }
  return glyphs;
}

EXPORT uint32_t checksum(Bench *b, const uint16_t *text, size_t units, size_t window) {
  uint32_t sum = 0x811C9DC5;
  for (size_t start = 0; start < units;) {
    size_t end = start + window < units ? start + window : units;
    size_t n = shape(*b, text, units, start, end);
    sum ^= uint32_t(n);
    for (size_t i = 0; i < n; i++)
      for (uint32_t value : {uint32_t(b->out.glyphs[i]), b->out.clusters[i], uint32_t(b->out.x_advances[i]),
                             uint32_t(b->out.x_offsets[i]), uint32_t(b->out.y_offsets[i])})
        sum = (sum ^ value) * 0x01000193;
    start = end;
  }
  return sum;
}
