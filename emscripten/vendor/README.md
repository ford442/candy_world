# Vendored OpenMP (unused)

`libomp.a` is a prebuilt LLVM OpenMP archive for an older Emscripten. Nothing
links it: since emsdk 7.0.5, `-fopenmp` in `emscripten/build.sh` links the
OpenMP runtime emsdk ships. See `docs/NATIVE_LAYER.md` ("Toolchain").
