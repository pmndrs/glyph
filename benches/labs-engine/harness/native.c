// Lets Node call a shaper built for this machine: `load(path)` returns the functions of `src/lib.rs`.
// Fonts and texts are passed as typed arrays, which the caller keeps alive.
#include <dlfcn.h>
#include <node_api.h>
#include <stdbool.h>
#include <stdint.h>

typedef struct {
  void *(*create)(const void *, size_t, uint32_t, uint32_t, size_t);
  void (*destroy)(void *);
  void (*place)(void *, uint32_t, float);
  uint32_t (*run)(void *, const uint16_t *, size_t, size_t);
  uint32_t (*checksum)(void *, const uint16_t *, size_t, size_t);
} Shaper;

static Shaper *arguments(napi_env env, napi_callback_info info, size_t count, napi_value *values) {
  void *shaper;
  napi_get_cb_info(env, info, &count, values, NULL, &shaper);
  return shaper;
}

static uint32_t number(napi_env env, napi_value value) {
  uint32_t n = 0;
  napi_get_value_uint32(env, value, &n);
  return n;
}

static void *pointer(napi_env env, napi_value value) {
  void *p = NULL;
  napi_get_value_external(env, value, &p);
  return p;
}

static void *array(napi_env env, napi_value value, size_t *length) {
  void *data = NULL;
  napi_typedarray_type type;
  napi_get_typedarray_info(env, value, &type, length, &data, NULL, NULL);
  return data;
}

static napi_value result(napi_env env, uint32_t n) {
  napi_value value;
  napi_create_uint32(env, n, &value);
  return value;
}

static napi_value create(napi_env env, napi_callback_info info) {
  napi_value v[4], handle;
  Shaper *shaper = arguments(env, info, 4, v);
  size_t length;
  void *font = array(env, v[0], &length);
  void *bench = shaper->create(font, length, number(env, v[1]), number(env, v[2]), number(env, v[3]));
  if (bench == NULL) {
    napi_throw_error(env, NULL, "the shaper refused the font");
    return NULL;
  }
  napi_create_external(env, bench, NULL, NULL, &handle);
  return handle;
}

static napi_value destroy(napi_env env, napi_callback_info info) {
  napi_value v[1];
  Shaper *shaper = arguments(env, info, 1, v);
  shaper->destroy(pointer(env, v[0]));
  return NULL;
}

static napi_value place(napi_env env, napi_callback_info info) {
  napi_value v[3];
  Shaper *shaper = arguments(env, info, 3, v);
  double value = 0;
  napi_get_value_double(env, v[2], &value);
  shaper->place(pointer(env, v[0]), number(env, v[1]), (float)value);
  return NULL;
}

static napi_value run(napi_env env, napi_callback_info info) {
  napi_value v[3];
  Shaper *shaper = arguments(env, info, 3, v);
  size_t units;
  uint16_t *text = array(env, v[1], &units);
  return result(env, shaper->run(pointer(env, v[0]), text, units, number(env, v[2])));
}

static napi_value checksum(napi_env env, napi_callback_info info) {
  napi_value v[3];
  Shaper *shaper = arguments(env, info, 3, v);
  size_t units;
  uint16_t *text = array(env, v[1], &units);
  return result(env, shaper->checksum(pointer(env, v[0]), text, units, number(env, v[2])));
}

static napi_value load(napi_env env, napi_callback_info info) {
  napi_value v[1], functions;
  arguments(env, info, 1, v);
  char path[4096];
  size_t length;
  napi_get_value_string_utf8(env, v[0], path, sizeof path, &length);
  void *library = dlopen(path, RTLD_NOW | RTLD_LOCAL);
  if (library == NULL) {
    napi_throw_error(env, NULL, dlerror());
    return NULL;
  }
  static Shaper shapers[16];
  static size_t used;
  if (used == 16) {
    napi_throw_error(env, NULL, "too many shapers in one process");
    return NULL;
  }
  Shaper *shaper = &shapers[used++];
  shaper->create = dlsym(library, "create");
  shaper->destroy = dlsym(library, "destroy");
  shaper->place = dlsym(library, "place");
  shaper->run = dlsym(library, "run");
  shaper->checksum = dlsym(library, "checksum");
  napi_property_descriptor all[] = {
      {"create", NULL, create, NULL, NULL, NULL, napi_enumerable, shaper},
      {"destroy", NULL, destroy, NULL, NULL, NULL, napi_enumerable, shaper},
      {"place", NULL, place, NULL, NULL, NULL, napi_enumerable, shaper},
      {"run", NULL, run, NULL, NULL, NULL, napi_enumerable, shaper},
      {"checksum", NULL, checksum, NULL, NULL, NULL, napi_enumerable, shaper},
  };
  napi_create_object(env, &functions);
  napi_define_properties(env, functions, sizeof all / sizeof *all, all);
  return functions;
}

NAPI_MODULE_INIT() {
  napi_property_descriptor property = {"load", NULL, load, NULL, NULL, NULL, napi_enumerable, NULL};
  napi_define_properties(env, exports, 1, &property);
  return exports;
}
