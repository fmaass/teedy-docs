# Not Node 24 yet: its readline throws ERR_USE_AFTER_CLOSE when inquirer 8 closes the
# prompt after stdin reaches EOF, which crashes the compiled binary on exit.
FROM node:22-alpine AS builder
WORKDIR /build
# Every local module main.js requires must be in the build context: pkg resolves
# the require graph at compile time, and a missing file becomes a MODULE_NOT_FOUND
# crash in the published binary that no npm-level test can catch.
COPY cookies.js document-data.js main.js package-lock.json package.json ./
RUN npm ci && npm install -g @yao-pkg/pkg
RUN pkg -t node22-alpine-x64 .

FROM alpine
ENV TEEDY_TAG= TEEDY_ADDTAGS=false TEEDY_LANG=eng TEEDY_URL='http://localhost:8080' TEEDY_USERNAME=username TEEDY_PASSWORD=password TEEDY_COPYFOLDER= TEEDY_FILEFILTER=*
RUN apk add --no-cache \
    libc6-compat \
    libstdc++ 
ADD pref /root/.config/preferences/com.sismics.docs.importer.pref
ADD env.sh /
COPY --from=builder /build/teedy-importer ./

CMD ["/bin/ash","-c","/env.sh && /teedy-importer -d"]
