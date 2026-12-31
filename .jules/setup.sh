git clone https://github.com/emscripten-core/emsdk.git
EMSDK_VERSION="$(cat .emsdk-version 2>/dev/null || echo 7.0.5)"
cd emsdk && ./emsdk install "$EMSDK_VERSION" && ./emsdk activate "$EMSDK_VERSION" && source ./emsdk_env.sh
npm install
