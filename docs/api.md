# REST API

Teedy exposes a full REST API under `/api/*`. Everything the web UI does is a call
to this API, so anything you can do in the browser you can automate.

## Interactive API docs

Teedy ships a browsable, interactive API reference (Swagger UI) at `/apidoc`. It is
served as static assets with no external/CDN dependencies and is reachable without a
session, so you can explore every endpoint, expand an operation, and use **Try it
out** to call the live API against your instance.

![The /apidoc Swagger UI listing the Teedy API operations grouped by tag.](images/apidoc.png)

The endpoint references embedded throughout this documentation (each feature page
lists its endpoints) and the examples below complement the interactive reference.

## Authentication

Three mechanisms authenticate an API request:

### Session cookie

A normal browser login sets a session cookie. Scripts can log in via
`POST /api/user/login` (form params `username`, `password`) and reuse the returned
cookie for subsequent calls.

### API key (recommended for scripts)

Create API keys in **Settings → API Keys**. Send the key in the `Authorization`
header:

```
Authorization: Bearer tdapi_<your-key>
```

An API key acts as the creating user and has exactly that user's permissions. The
raw key is shown **only once** at creation — store it securely.

### Device token (for native apps)

Servers that list `device-tokens` under [Optional features](#optional-features) accept the token of a
signed-in device:

```
Authorization: Bearer tddev_<token>
```

It expires and can be revoked; see [Device tokens](authentication.md#6-device-tokens).

## Request format

Mutations use `application/x-www-form-urlencoded` bodies (form parameters), not
JSON. File uploads use `multipart/form-data` on `PUT /api/file`.

## Key resources

| Resource | Purpose |
|----------|---------|
| `/api/document` | Documents (CRUD, search, trash) |
| `/api/file` | Files attached to documents (upload, versions) |
| `/api/tag` | Tags |
| `/api/user` | Users, login, password |
| `/api/apikey` | API keys |
| `/api/acl` | Access-control entries (sharing/permissions) |
| `/api/group` | Groups |
| `/api/comment` | Comments |
| `/api/metadata` | Custom metadata fields |
| `/api/vocabulary` | Controlled vocabularies |
| `/api/route`, `/api/routemodel` | Workflows (routes and route models) |
| `/api/tagmatchrule` | Auto-tagging rules |
| `/api/webhook` | Webhooks |
| `/api/auditlog` | Audit log |
| `/api/theme` | Branding: name, colors, images, custom CSS and JavaScript (admin) |
| `/api/oidc` | OIDC login/callback |
| `/api/app` | Application info (version, status) |

## Examples

Log in and reuse the cookie:

```bash
curl -c cookies.txt -X POST https://teedy.example.com/api/user/login \
  -d "username=admin" \
  -d "password=changeme"
```

Create a document with an API key:

```bash
curl -X PUT https://teedy.example.com/api/document \
  -H "Authorization: Bearer tdapi_<your-key>" \
  -d "title=Invoice 2026-001" \
  -d "language=eng"
```

Upload a file to that document:

```bash
curl -X PUT https://teedy.example.com/api/file \
  -H "Authorization: Bearer tdapi_<your-key>" \
  -F "id=<document-id>" \
  -F "file=@invoice.pdf"
```

Check the running version:

```bash
curl https://teedy.example.com/api/app
```

## Optional features

`GET /api/app` lists the optional features of the server in `capabilities`, an array of names. Check for
a name there before you use the feature, instead of comparing version numbers. Servers older than 3.9 do
not send the array; treat that as an empty list. Ignore names you do not know.

Some features depend on the server's configuration. Their names are listed only while the feature is
available.

| Name | Meaning |
|------|---------|
| `device-tokens` | API requests may authenticate with the token of a signed-in device. See [Device tokens](authentication.md#6-device-tokens). |
| `typed-api` | The server's own API document, `/apidoc/openapi.json`, marks the operations whose responses it describes in full. See [Typed responses](#typed-responses). |

## Typed responses

An operation in `docs-web/src/main/webapp/public/apidoc/openapi.json` is *typed* when the
document describes its response bodies and a test compares real responses with that description.
Typed operations carry the extension `x-conformance: true`. For all others, the document lists the
parameters, and any response it shows is unchecked.

The test fails when a response has a property the schema does not declare, at any depth, when a
`required` property is missing, and when a type, content type or status differs. Clients should still
ignore properties they do not know, because a later version may add some.

To type an operation:

1. Read the resource code and describe the response under `components.schemas`. List a property as
   `required` only if the server always sends it, and say in the `description` of the others when they
   are there. Leave `additionalProperties` out, unless the object is a map with free keys.
2. Refer to the schema from the operation's response and add `"x-conformance": true` to the operation.
3. Add a case per response shape to
   `docs-web/src/test/java/com/sismics/docs/rest/TestOpenApiConformance.java`. Name the optional
   properties the case is there for with `showing(...)`.

For the document operations, the test also demands that the cases together show each optional property
present and absent, and each nullable one with and without a value. A state the server cannot produce is
listed in the test with the reason.

Run the test from the repository root:

```bash
./mvnw -pl docs-web -am test -Dtest='TestOpenApi*' -Dsurefire.failIfNoSpecifiedTests=false
```

## See also

- [Workflows](workflows.md#api-reference) — route and route-model endpoints
- [Vocabulary](vocabulary.md#api-reference) — vocabulary endpoints
- [Admin guide](admin-guide.md) — webhooks, users, audit log
- [Authentication](authentication.md) — session vs API-key auth
