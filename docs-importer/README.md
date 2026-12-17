# File Importer

This tool can be used to do a single import of files or to periodically scan for files in an input folder.

## Upstream artifacts and this repository's build

The upstream sismics/docs project publishes prebuilt binaries for Windows, Linux and macOS (`docs-importer-win.exe`, `docs-importer-linux`, `docs-importer-macos`) at <https://github.com/sismics/docs/releases>, and the `sismics/docs-importer` Docker image. Those are not built from this repository and do not contain its importer fixes.

This repository publishes no importer binary or image. It builds one artifact: a Docker image that runs `/teedy-importer`, an x64 binary for Alpine (musl) Linux, packed from this source with `@yao-pkg/pkg` on Node.js 22. To get the importer with this repository's fixes, build that image (see [Build the Docker image](#build-the-docker-image)) or run the importer from source.

## Usage

```console
node main.js (from source, after npm ci)
./teedy-importer (the binary built by this repository, Alpine Linux x64)
```

The upstream binaries are started the same way (`./docs-importer-linux`, `./docs-importer-macos`, `docs-importer-win.exe`).

A wizard will ask you for the import configuration and write it in `~/.config/preferences/com.sismics.docs.importer.pref`.
Words following a `#` in the filename will be added as tags to the document, if there is a tag with the same name on the Server.

For the next start, pass the `-d` argument to skip the wizard:

```console
node main.js -d
```

## Daemon mode

The daemon mode scan the input directory every 30 seconds for new files. Once a file is found and imported, it is **deleted**. You can set a `copyFolder` to copy the file to before deletion.

## Docker

### Build the Docker image

From the root of this repository:

```console
docker build -t teedy-importer docs-importer
```

The build stage runs on Node.js 22 and packs `main.js` and its dependencies into `/teedy-importer`; the final Alpine image holds that binary, the settings template and `env.sh`, which fills the template from the environment variables below.

### Run the Docker image

The docker image needs a volume mounted from a previously generated preference file at `/root/.config/preferences/com.sismics.docs.importer.pref`. The container will start the importer in daemon mode. It will look for files in `/import`.
Example usage:

```
docker run --name teedy-import -d -v /path/to/preferencefile:/root/.config/preferences/com.sismics.docs.importer.pref -v /path/to/import/folder:/import teedy-importer
```
### Environment variables
Instead of mounting the preferences file, the options can also be set by setting the environment variables `TEEDY_TAG`, `TEEDY_ADDTAGS`, `TEEDY_LANG`, `TEEDY_COPYFOLDER`, `TEEDY_FILEFILTER`, `TEEDY_URL`, `TEEDY_USERNAME` and `TEEDY_PASSWORD`.
The latter three have to be set for the importer to work. The value of `TEEDY_TAG` has to be set to the UUID of the tag, not the name (The UUID can be found by visiting `baseUrl/api/tag/list` in your browser). `TEEDY_ADDTAGS` accepts `true` or `false` in any letter case; any other value counts as `false`.
Example usage:

```
docker run --name teedy-import -d -e TEEDY_TAG=2071fdf7-0e26-409d-b53d-f25823a5eb9e -e TEEDY_ADDTAGS=false -e TEEDY_LANG=eng -e TEEDY_URL='http://teedy.example.com:port' -e TEEDY_USERNAME=username -e TEEDY_PASSWORD=superSecretPassword -v /path/to/import/folder:/import teedy-importer
```

## Build from sources

The Docker image and the packed binary are built on Node.js 22. Running the importer from source (`npm ci`, then `node main.js`) needs Node.js 20 or later.

To pack the binary outside Docker:

```console
npm ci
npm install -g @yao-pkg/pkg
pkg -t node22-alpine-x64 .
```

This writes `teedy-importer` to the current directory: the same Alpine (musl) Linux x64 binary the Docker image ships. It does not produce Windows, macOS or glibc Linux binaries.
