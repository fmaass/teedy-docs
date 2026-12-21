# Changelog

All notable changes to this fork are documented here. The format is based on
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project follows
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

Per-release detail lives in the [GitHub releases](https://github.com/fmaass/teedy-docs/releases).

## [Unreleased]

### Security
- The PostgreSQL driver moves to 42.7.15, which fixes several published vulnerabilities. If your `DATABASE_URL` has no extra parameters, nothing changes for you. Otherwise check it before you update, because the driver now refuses some settings that it used to ignore, and Teedy then cannot connect to its database:
  - `ssl` with a value that is neither `true`, `false` nor empty, for example `ssl=require`, while `sslmode` is not set. The old driver did not enforce encryption in this case. Use `sslmode=require` or a stricter mode instead.
  - `sslNegotiation=direct`, if a proxy in front of the database handles the encryption and does not announce the `postgresql` protocol (ALPN).
  - `requireAuth`, if it names no method or excludes every method.
- Jetty moves to 12.1.16, which fixes several published vulnerabilities.
- If the server does not confirm a sign-out, Teedy now says that you may still be signed in and lets you try again, instead of showing the login form.
- After you sign out, Teedy loads the login page from scratch. Requests still running from the previous account can no longer open a page, show a message or send further requests after the next person signs in.
- The guest account can no longer hold the administrator right. Previously, adding it to the administrators group, or to a group inside that one, gave this right to every visitor who used the guest login. The server now refuses a change that would give the guest account this right through a group that did not give it before (status 400, `GuestAdministratorError`). Signing in as guest never grants the right, even if older data still assigns it.

### Added
- Teedy now asks for confirmation before you discard unsaved changes to a document or lose files waiting to be uploaded. The question appears when you leave the form, open another document, import an email or sign out. If you close or reload the tab, the browser may ask instead.
- The search field now also finds documents by the names and synonyms of their tags and by the text of their comments. A tag counts only if you can see it. After tags are merged, their old names still find the documents, because they become synonyms of the remaining tag. At the first start after the update, Teedy rebuilds the search index once in the background. Until that is done, searches can miss documents. The rebuild uses the text already stored in the database, so no file goes through text recognition again and no action is needed.
- A share link can now have a last day. Choose it when you create the link, or set, change or remove it later on the document's Permissions tab. The link works through the end of that day in the server's time zone. An expired link stays in the list, marked as expired, and you can give it a new last day. It no longer counts as sharing the document, for example in a `shared:yes` search. Existing links have no last day and keep working. For files opened through a share link after the update, browsers ask the server again each time, so an expired or revoked link no longer gives access to them. If you have your own right to read the document, you can still open them. If you use the API: `PUT /share` accepts an optional `expiry_date` (`yyyy-MM-dd`). `POST /share/{id}` requires `expiry_date`, and an empty value removes the last day. Any other format is refused with status 400 (`ValidationError`). For links with a last day, the `acls` in `GET /document/{id}` also contain `expiry_date` and `expired`.
- The Users page now shows which users are administrators, and whether by their own role or through a group. You can also add users to the administrators group there, or remove them from it.
- For API clients: `GET /group` now returns the `id` of each group, `GET /group/{name}` returns `member_ids`, and `GET /user/list` returns `admin_effective` and `admin_groups` to administrators, but never to a device token. `DELETE /group/{name}/member/{userId}` removes a member by user ID. When you add or remove a member by name, you can send the optional `group_id` and `user_id`. If you send them and a name now belongs to a different group or user, the server answers with status 400 (`StaleTargetError`) and changes nothing.
- In the new interface, administrators can define document types under Settings > Document types. Each type has a name, an optional icon and an ordered list of custom metadata fields, which can be marked as required. Documents cannot be given a type yet. The new interface is a preview and is off by default. Each user can switch it on for their browser under Settings > User account.

### Changed
- The container tag `latest` now always means the newest release. Until now it followed the main branch, which carries unfinished work. Builds of the main branch are published as `edge`: if you want them, change your image tag from `latest` to `edge`. For production, a pinned version tag is still recommended.
- An `edge` image published on 20 December 2026 contained early work for v3.9 and raised the database schema to level 72. If the startup log says "Found database version 72, new version is 70", your database is already at level 72. This release can use it without a downgrade.
- WebP pictures that need more than 512 MB of memory once decoded, or more than half of the memory Teedy may use, are no longer decoded. For such a picture, of about 130 megapixels or more, no new thumbnail is made and no text is recognized (processing it again also drops text recognized earlier), and exporting its document as a PDF fails; the file itself stays as it is and can be downloaded. To raise the limit, set the Java system property `com.twelvemonkeys.imageio.maxImageBytes`.
- Lucene moves to 10.6.1. It can read the existing search index. If you go back to an older release afterwards, Teedy rebuilds the index from the database at the next start.
- In the new interface (preview), the administrator settings are grouped into four areas: Access & Users, Content Model, Integrations and System. Inbox scanning is now called Mail import there and is listed under Integrations, together with the webhooks. About can also be opened from System. The addresses of the pages stay the same, and the default interface is unchanged.
- In the new interface (preview), Teedy asks before you leave the configuration, branding, LDAP, OIDC or mail import page with unsaved input, or the account page with an unsaved password change. If one of these cannot be saved, the message also gives the server's reason, if there is one. The OCR switch, the branding images and the appearance settings say that they take effect at once. Teedy asks before it resets a branding image. If you empty a mail server or mail import field that cannot be emptied there, the stored value appears again with a note.

### Fixed
- Saving a document again after a failed upload no longer removes tags that the server assigned in the meantime.
- Teedy now keeps changes you make while a document is still loading. Previously, the saved values overwrote your changes when the document finished loading. Any tags you select while it loads are added to the existing tags.
- If you created a document and one of its files failed to upload, removing the document's last tag or last custom field value before saving again had no effect. The removal is now saved.
- If one file failed to upload and you removed it from the list, saving again uploaded the previously successful files a second time. Teedy now skips files that have already been uploaded.
- In dark mode, the code samples in the search help and the controls and links in the description editor were hard to read. On phones, the pinned quick filter had a light bar. These elements now use the colours of the dark theme.
- After switching themes, some parts of the page did not appear as intended until you reloaded it. The new theme now takes effect consistently without a reload.
- The numbers in the tag tree now match the document list when a tag with sub-tags is selected or excluded. The list already counted the sub-tags in, but the numbers looked only at the tag itself. They can therefore change after the update.
- Some auto-tagging rules could stall file processing or leave a rule test waiting indefinitely. Both now stop waiting after two seconds per rule.
- Text recognition now picks up scanned pages in PDFs that also contain typed text, stamps or unreadable text layers. Existing files are not processed again automatically.
- If a PDF used a Chinese, Japanese or Korean font with one of the standard encodings but did not contain the font, its text was missing in the viewer and the page organizer. It is now shown if a font on your device contains the characters.
- Disabling or deleting a user, removing a member from a group, and moving or deleting a group could leave no enabled administrator if the right came only through a group. Teedy now refuses such a change with status 400 (`LastAdministratorError`). The existing protection works as before: users who are administrators by their own role cannot be disabled or deleted, and the administrators group cannot be deleted.
- Users with names such as `alice+office`, which can come from a directory, could be added to a group but not removed from it. Removing them now works.
- The tag for documents created by inbox scanning could not be removed: the page said it was saved, but the server kept the old tag. Emptying the field now removes it.
- If the server refused a change to a custom metadata field or a vocabulary entry, the editor closed and your input was lost. The editor now stays open with your input.
- The configuration, branding, LDAP, OIDC and inbox scanning pages now read the stored settings again each time you open them. Previously, they could show older values, and saving one field then wrote those back over newer ones. The Save buttons wait until the stored settings are read, except on the configuration page of the default interface.
- If you cleared the stored OIDC client secret and typed a new one before saving, no secret was stored although the page said so. The new secret is now saved.
- If you edited the LDAP or OIDC fields, then switched LDAP or OIDC off and saved, only the switch was saved, but the edits could still be in the fields when you switched it on again. The fields now show the stored values.
- The switches on the LDAP, OIDC and inbox scanning pages and the OCR switch now have names that screen readers can read out.

## [3.8.11] - 2026-12-19

There is no database migration. The schema level remains 70.

### Security
- The ids of share links are returned only to users who may edit the document themselves. Everyone else gets at most the entry for the link they used to open the document. The rule covers the document's own permissions and those it inherits from tags. It also covers tag details and the document history, which says "a share link" where it would otherwise give the id. For a share entry on a tag, what matters is whether you can edit that tag.
- Signing out or signing in to a different account in the same browser tab now clears the previous account's cached documents, tags and PDF data from memory. It also clears the tag selection and search.
- Libraries and the Ubuntu base image are raised past the HIGH and CRITICAL findings of the dependency and image scans: FreeMarker 2.3.35, Guava 33.7.2, jsoup 1.23.2, Jackson 2.22.3, axios 1.20.0, DOMPurify 3.5.0, Vue 3.5.42, vue-i18n 11.4.19, follow-redirects 1.16.2 and source-map-js 1.2.2, plus brace-expansion 5.0.11 and js-yaml 3.15.2 in the importer. The image build now also installs the package updates Ubuntu has published since the pinned base image was built.

### Added
- Two or more tags can be merged into one from the tag management page. Choose one of the selected tags or a new tag as the target. Each document with any of the merged tags gets the target tag once. Sub-tags move under it, and auto-tagging rules point to it. The old names and synonyms become synonyms of the target, so searches for them still work. The merged tags are then deleted. A preview comes first, and nothing changes until it is confirmed. A merge cannot be undone. The preview counts only documents you can see, but documents you cannot see that carry a merged tag are re-tagged too. Permissions are combined, so people with access through any of the tags may gain the same access to the other documents under the merged tag. You need edit rights on every tag involved. The inbox tag, the tag actions of workflows and saved filters are not updated. If any of them use a merged tag, change them by hand. For API clients, `POST /tag/merge` only previews the merge unless `dryRun` is `false` (#298).
- The tag tree beside the document list now has the same filter box as the tag management page. Type part of a name to see matching tags with their parents expanded. This works in the side menu on a phone too. The filter box appears only in the tree view, not in the facets view (#323).
- Both tag trees show up to three synonyms after a tag's name, then a count. Both filter boxes find tags by their synonyms. The "Show synonyms" switch lets you hide them. It appears once a tag has a synonym and is remembered per browser. When you use a synonym in a `tag:` search, a line below the search field tells you which tag it searched for (#322).
- If you create a tag with the same name as a tag you can see, a warning shows the existing tag's path. You can still create the tag. Upper and lower case are ignored. The comparison covers only tags you can see, so the warning never reveals a hidden one (#315).
- When you create a tag on the tag management page, the parent picker filters as you type, like the one on the tag edit page (#314).
- You can delete a single version of a file from the version history if you have edit rights on the document and the file has more than one version. Deleting the latest version makes the previous one current again. The server refuses to delete the last remaining version this way, even if someone else deletes another version at the same moment. API clients can ask for the same check with `keepLastVersion=true` on `DELETE /file/{id}` (#344).
- An unknown address now shows a "Page not found" page with a link back to the documents instead of a blank page. Visitors who are not signed in still go to the login page.

### Changed
- A `title:` search now finds documents whose titles contain the search term, regardless of case. Previously, the whole title had to match, so `title:Hornbach` missed "Rechnung Hornbach 2024". If you use several `title:` terms, all must now match. Previously, any one was enough. `%` and `_` are taken literally. The `search[title]` API parameter follows the same rules, and blank values in it are ignored.
- Numbers in a search are no longer matched with typo tolerance. `2024` no longer finds 2023 or 2025. A number matches exactly or, as the last search term, also matches the beginning of a longer number. This applies to digits with single `.` or `,` separators too. Words keep their typo tolerance, and `2024~` still asks for a fuzzy match. No reindex is needed.
- The number beside a parent tag in the document list's tag tree now counts each document once across the tag and its sub-tags. It matches the list you see when you click the tag. Previously, a document tagged with both a parent and its child counted twice. The tag management page still counts only documents tagged directly, and its tooltip now says so. `GET /tag/stats` and `GET /tag/facets` gain `subtree_stats` and `subtree_facets`. The existing fields keep their meaning.
- The importer's Docker build and packaged binary use Node.js 22. Running the importer from source still needs Node.js 20 or later.

### Fixed
- The link in the password recovery email opened a blank page. It now opens the reset form, even in emails already sent. Other old-format addresses, such as `#/document/<id>`, old links to a file and old settings pages, now lead to their current page.
- Scanned PDFs that store their pages as JPEG 2000 or JBIG2 images showed only the page background in the viewer and the page organizer. Adobe Acrobat uses these formats when it optimises a scan. The decoders for both formats and the standard PDF fonts now ship with the app (#340).
- After uploading files to a new document, the document list kept showing it without a thumbnail until a reload. The list now refreshes after an upload or a file deletion, and a thumbnail the server finishes later replaces its placeholder by itself, for up to three minutes of processing (#343).
- When a document had one file with several versions, the file count in its header included every version and the Download button produced a ZIP. The count now includes only current files. If a document has one file, the Download button downloads that file. `file_count` in `GET /document/{id}` changes accordingly.
- When the server refuses to create a user, the dialog shows the server's reason instead of only "failed to create user". The password field states the rule up front. The password must be 8 to 50 characters long and include an uppercase letter, a lowercase letter and a digit. It must not be the username (#342).
- A document restored from the trash could come back with a link to a tag that had been deleted in the meantime, and an inbox import could link a document to an inbox tag that no longer exists. Both now leave the deleted tag out.
- On narrow screens, the document header's buttons ran off the side, and on a phone Download could not be reached. The buttons now wrap, and on a phone Delete is reduced to its icon.
- Dates and language names now follow the language chosen in the app instead of the browser's language or fixed English names. The labels read out for tables and page controls are translated in all twelve languages. The German logout button and workflow tab are no longer in English.
- On a phone, a long synonym match in the tag picker made the page scroll sideways and moved the list away from its field. The list now stays under the field, and long entries wrap.
- The arrow and position of the tag quick menu were wrong when the menu had opened above its row and then shrank while filtering.
- The importer crashed in its setup wizard and on its first upload because it asked for a spinner that does not exist.
- `TEEDY_ADDTAGS=false`, the default of the importer's Docker image, was read as true, so tags from `#` words in file names were added although they can grant access to the document. The setting now accepts `true` or `false` in any letter case. Any other value counts as `false`.

## [3.8.10] - 2026-09-02

There is no database migration; the schema level remains 70.

### Added
- A synonym can be promoted to the tag's main name from the tag edit page. Every synonym chip carries an action that swaps it with the name in the form: the promoted word becomes the tag's name and the name it replaces leads the synonym list, announced as a pending swap until Save sends it as the single update it always was. Documents keep resolving to the tag across the swap, because they link to it by identifier and not by name (#280).
- A synonym can be split off into its own tag from the tag edit page. The action takes the synonym off its tag and creates a standalone tag with that name in one step, under the same parent and in the same colour, and confirms with the server's spelling of both names. Documents do not follow a split: nothing records which synonym a document was tagged through, so they stay on the original tag, the new tag starts empty, and the confirmation says so. The name is judged exactly as it would be in the create form — a word that is another visible tag's synonym is refused — and the split is offered only on synonyms the tag has already been saved with, leaving unsaved edits on the form intact (#280).

### Fixed
- A workflow could not be started on installs where a group the seeded route model targets had been renamed before the rename repair existed: the model was still offered, but starting it — or re-saving it — failed with a generic message and left nothing in the log to explain it. A route model's group targets now resolve by name first and by the stored identifier as a fallback, and whether a model is offered is derived through the same resolution, so a model is offered exactly when it can actually start. A save whose target resolves to a different group than the one that was picked is refused rather than written. Targets that had already drifted are repaired once at application start, idempotently and only where the stored name matches no live group, and every repair is written to the application log. Where a target still cannot be resolved, the server's own reason is shown instead of a bare failure, both when starting a workflow and when saving a route model (#312).
- The input for adding a linked document kept its own narrow width inside a much wider row, so long document titles were clipped; it now fills the row. The field accepts the whole search syntax the search bar documents — `tag:`, `by:`, `after:` and the rest — because it queries the same document list, and nothing said so: a help button beside it now opens that same operator list, so both places explain the syntax from one text (#309).
- The compact create card on the tag management page had no icon field. The picker lived only in the full form, which the card reveals behind a button labelled "Permissions", so the icon feature looked missing to anyone who never expanded permissions; it is now on the card itself, and an icon can be chosen while creating the tag without opening the reveal (#324).
- Settings > Users offered a delete action on the built-in guest user and on administrators, which the server refuses by design, and reported every refusal other than "reassign required" as a generic "failed to delete", so the reason never reached the screen. Those rows no longer offer delete — the same rule the disable toggle already used — and for the refusals that remain, such as a bad reassign target, the server's own message is shown with the failure (#325).
- With "Assigned to me" or "Favorites" switched on and nothing to show, the document list rendered the pristine empty state and its "Add your first document" invitation, although a document created from that button could never satisfy either toggle. With either toggle active the list now says that no documents match and offers no action; a list that has not been filtered at all keeps the invitation (#308).

## [3.8.9] - 2026-08-26

This release contains database migrations to schema level 70 (comment edit timestamps, access events, published filters, the tag-name repair marker, tag icons, tag synonyms).

### Added
- A saved filter can be shared with everyone on the instance. Any user may publish one of their own filters; it then appears for every other user in a "Shared by others" section of the saved-filters list, separate from their own filters and labelled with the name of whoever published it. Anyone may apply a shared filter — the results are always their own documents, because the search is permission-scoped — but only its owner may rename, re-save, delete or unpublish it, and an administrator may additionally unpublish anyone's, which withdraws the sharing without touching the filter itself. A shared filter that uses a tag the viewer is not allowed to see is shown greyed out and cannot be applied, with a tooltip saying so; it is never quietly applied with those tags dropped, and neither the tag's name nor its identifier is sent to that viewer (#51).
- Tags can be deleted from the tag management tree, from a right-click menu or the row's own button. Only a fully unused branch may go: the tag itself carries no document and neither does anything below it, and deleting it removes the whole branch. A tag that is still on a document — or that has a sub-tag which is — offers no delete and says why, so an unused chain of parents above a used sub-tag keeps its structure; nothing is ever un-assigned from a document to make a tag deletable (#298).
- A "Reduce tags" action in the document list's selection toolbar takes redundant parent tags off the selected documents: a tag goes only when a tag below it — at any depth — is on that same document, so a document tagged Insurance / Car / 2026 in full keeps only 2026. It always previews first and removes nothing until the removal is confirmed, then reports what came off each document. It runs on the current selection, so a filter and a page size decide the batch; there is no instance-wide sweep. Tags you cannot see never cause a removal, and selected documents you cannot edit are reported as left untouched (#293).
- A "Clean up unused tags" action on the same page finds every fully unused branch at once. It lists them first and deletes nothing until the deletion is confirmed, then reports exactly which tags were removed. A tag an auto-tagging rule points at counts as in use even with no documents on it, so a cleanup cannot quietly break a rule (#298).
- A comment's author can edit it in place. Every reader sees an "edited" marker on a changed comment, with the time of the last edit in its tooltip; the original posting time is never altered. Only the author may edit — a document editor who could delete the comment still cannot rewrite it (#285).
- Documents and files count how often they are opened. Each user sees their own count on the document view and beside each file; administrators additionally see per-user counts, totals and a most-used ranking on the statistics page, limited to documents they can read themselves. An opening is counted when the server actually serves the document or the file's content — thumbnails, extracted text, list views and anonymous share links do not count — and recording never gets in the way of the read itself. Whether other users can see who opened a document is deliberately not part of this release (#300).
- A new tag can be created without leaving the document edit view. Typing a name no tag matches offers a "Create tag" row in the tag picker; choosing it opens a panel beside the form with the full tag form — name pre-filled, colour, parent, permissions — and saving creates the tag and adds it to the document in one step. The document itself is still saved by you, as before (#288).
- The tag colour can be typed as a hex code again, beside the colour picker, in every place the tag form appears; an invalid code is refused inline and never applied (#303).
- Permissions can be set while creating a tag in tag management: a "Permissions" control expands the compact create row into the full tag form, so the tag is born with its access rights instead of needing a second visit (#306).
- A tag can carry an icon: either an emoji (one emoji, typed or pasted, with a small grid of suggestions) or one icon from a single custom set that administrators upload on the tag management page (PNG or SVG, up to 32 KB, checked by content and served with a strict content policy). The icon shows wherever the tag shows — list and document chips, the tag tree, facets, search — and a switch in the interface hides tag icons entirely. A tag without an icon looks exactly as before, and deleting an uploaded icon simply leaves its tags icon-less (#287).
- A tag can carry synonyms, managed as chips on the tag edit page. Searching `tag:<synonym>` finds the tag's documents, and typing a synonym in a tag field suggests the tag itself, labelled "via <synonym>"; list chips and facets keep showing the tag's own name. A synonym cannot take the name of a tag you can see, and a tag cannot take a name that is one of your visible synonyms — both are refused when you save, and a live hint warns while you type. Tags you cannot see are never revealed by any of this (#280).

### Fixed
- Tag names could be created and renamed carrying Unicode whitespace that does not render — a zero-width space, a joiner, a byte-order mark, or one of the exotic spaces (thin, hair, en, em, no-break, ideographic) — which made two tags look identical while being different, and made a tag impossible to retype. The two kinds are now handled differently, because they mean different things: an invisible character that renders as nothing is removed from the name without comment, since nobody can see it or be asked to delete it, while every whitespace character that shows as a gap is treated exactly as an ordinary space already was: trimmed off the ends of the name, and refused inside it with the same message — a tag name still may not contain a space, however it was typed, and " Report " still stores "Report" whether that padding was an ordinary space or a no-break one. A name left with nothing at all is refused too. Names already stored are repaired once, during the upgrade: every whitespace character is stripped from them, each change is written to the application log with the tag and the name before and after, and where a repair would leave one user with two identically named tags both are left alone and logged instead, because merging tags is a decision rather than a guess (#305).
- The French placeholder of the permissions search box was too long for a narrow phone viewport and was cut off; it is shorter now.


## [3.8.8] - 2026-08-25

There is no database migration; the schema level remains 64.

### Added
- Duplicating a document now carries its outgoing links: the copy's "links to" list matches the original's, limited to link targets the duplicating user is allowed to read, with duplicate rows collapsed. The "linked from" list starts empty on the copy, because those links belong to the other documents and copying them would silently edit documents the user never touched. This applies to the single duplicate action and the bulk duplicate, which run the same operation (#292).
- The linked-documents lists can also be sorted by the linked document's own creation date, oldest or newest first, beside the title orders — one choice driving both lists for the session. Each relation now carries that date; a document whose stored date is missing sorts last in either direction (#296).
- A loaded saved filter is marked as modified once one of its criteria is edited, instead of silently dropping back to the plain state: the toolbar keeps the filter's name in a faded modified label, spelled out for screen readers rather than carried by colour alone, and the loaded filter's identity survives reload because it travels in the address bar. Clearing the filters removes it (#297).

### Fixed
- The user-and-group search inputs on the permissions panels sized their box for the English placeholder, clipping longer languages — reported in German on the tag page. They now grow to fit the longest shipped translation and wrap to their own line on narrow cards; the document permissions panel had the same defect on phones in every language and is fixed the same way (#301).
- Custom metadata definitions listed in a case-sensitive order on databases with a case-sensitive collation, so all upper-case names sorted before all lower-case ones; the default listing now compares names case-insensitively (#291).
- The right-click tag menu could land outside the viewport when the document table was wider than a narrow screen; it now clamps its position back into view, and its narrow-screen width leaves room for its own padding and border (#284).
- The tag edit page's document count froze at first open because nothing refreshed its private cache; it now follows the shared count that document changes already update.

## [3.8.7] - 2026-08-23

There is no database migration; the schema level remains 64.

### Added
- The selected documents can be duplicated from the list's action bar. Before any copy is made, the estimated size of the batch is checked against the owner's remaining quota, so a run that would not fit is refused up front instead of failing partway through (#294).
- Typing a document title proposes up to five similar existing titles, so an accidental duplicate is visible before the document is created (#295).
- The tag management tree shows each tag's document count; the counts are re-read every time the page is opened, so they no longer go stale after documents are added or removed elsewhere (#298).
- The tag pickers have their own search box with a labelled clear button, and after narrowing the list the arrow keys start again from the first visible match instead of a remembered position (#286).
- The document list's filter button shows which saved filter is active — its name and colour while the current filters match a stored definition, compared as filters rather than as text, and its plain state the moment one dimension is edited (#297).
- The linked-documents lists can be sorted by title in either direction from one control covering both lists; the default keeps the order the server sent, and the choice lasts for the session (#296).

### Fixed
- The left pane scrolls when its content exceeds the window height, so the lower navigation entries stay reachable on small screens and long tag trees (#299).

## [3.8.6] - 2026-08-23

There is no database migration; the schema level remains 64.

### Changed
- Database connections are pooled by HikariCP instead of Hibernate's built-in pool. `DATABASE_POOL_SIZE` keeps its meaning and precedence but is now a ceiling rather than a reservation: connections above an idle floor of 2 are closed again after 10 minutes, a burst larger than the pool waits up to 30 s for a connection instead of failing immediately (#230), a connection is validated before it is handed out, and one held for more than 5 minutes logs an apparent-leak warning with the stack that took it. See ADR-0028.
- Search still forgives a typo anywhere after the second character of a term, in OCR'd file content as much as in titles and metadata, but no longer inside the first two: searching for `helko` finds `hello`, searching for `hallo` no longer does. Requiring the first two characters to be right is what lets the typo-tolerant match seek into each field's term dictionary instead of scanning all of it (#290).
- A superseded document search is cancelled in the browser, so a slow earlier response can no longer arrive after a newer one and overwrite the list; the cancellation is client-side only, and the server still finishes the search it already started (#290).

### Fixed
- A search no longer builds a highlight for every match in the index, only for the rows of the page it returns, and the search suggestions are built once per index change instead of once per request. Both ran on every search — the first over the entire stored text of every matching file — which is why a typo'd term could cost many times what the same term spelled correctly did. This is a candidate fix for the slow searches reported on a large document set and may resolve them (#290).
- Opening a second tag's documents from the tag edit page replaced nothing — the previous tag stayed selected and the list came back empty — so the tag edit page now starts from a fresh filter, while the tag chip's action keeps adding to the current one (#289).
- With twenty or more tags the right-click tag menu collapsed its rows to a few pixels — still clickable, so a tag could be assigned unseen — and clipped long names at a fixed width; the rows now keep their height, the list scrolls, the panel widens with the viewport up to 24rem, and each row shows its full name as a tooltip (#284).
- `GET /metadata` without a `sort_column` listed custom metadata definitions in UUID order, so the Settings table and the new-document form showed the fields in a different order each time; the default is now the name (#291).

## [3.8.5] - 2026-08-15

There is no database migration; the schema level remains 64.

### Added
- Every OIDC setting can be supplied as a `DOCS_OIDC_*` environment variable (`docs.oidc_client_secret` → `DOCS_OIDC_CLIENT_SECRET`), so the client secret no longer has to travel through `JAVA_TOOL_OPTIONS`, whose full value the JVM prints to stderr at startup. Precedence is unchanged where it existed: a value saved in the admin UI wins, then the `-D` system property, then the environment variable, then the built-in default; an empty environment variable counts as unset. The admin UI labels a field resolved from the environment the same way it already labels one resolved from a JVM property.
- The tag management tree has a search box that filters the tree in place, revealing matches nested inside collapsed parents so a tag can be found by typing instead of expanding branches one by one (#279).
- The tag edit page shows the tag's document count and has a "view documents" action that opens the document list filtered to that tag (#281).

### Changed
- On a narrow screen, the document list's quick-filter row stays pinned above the scrolling list instead of scrolling away with it (#277).

### Fixed
- Image and PDF cards in a document's grid ("Raster") view open the file preview when clicked, the same as the icon cards — the earlier fixes had addressed the document-list gallery, a different view (#235).
- The database connection opened during startup and migrations now has bounded connect and login timeouts, so an unreachable database at boot fails fast and lets the container restart instead of hanging indefinitely; an over-large timeout value is clamped rather than overflowing.

## [3.8.4] - 2026-08-14

There is no database migration; the schema level remains 64.

### Changed
- The right-click tag menu's add-tag control is now a search box over an inline list of tag buttons — the whole menu is one panel, typing narrows the list, and the clear button simply empties the search (#274).
- In the document's grid view, file cards share one media height, so an image card and a PDF card keep their filename and actions aligned; a PDF scrolls inside its card instead of stretching it (#283).

### Fixed
- Clicking a gallery thumbnail reliably opens the document. The card's link was a native drag source, so the few pixels a real click travels could silently start a drag and swallow the click — thumbnails were affected, icon cards were not (#235).
- The About dialog shows the product name and build regardless of a configured brand name, so a bug report always identifies the actual product; every other surface keeps the brand (#282).

## [3.8.3] - 2026-08-13

There is no database migration; the schema level remains 64.

### Added
- The About dialog shows the build's commit id next to the version, linked to the commit on GitHub; a build without a stamped commit omits it (#275).
- Administrators get a "Report a bug" action in the About dialog that opens a prefilled GitHub issue, and a "Copy diagnostics" action that copies the server's Jetty, Java and operating-system versions to paste into a report (#275).
- The right-click tag-search filter has a clear button (#274).

### Changed
- The right-click tag menu opens as a single panel instead of auto-opening its search field (#234).
- The Branding page gives the image labels their own row and states each image's expected format and size (#273).
- The file-viewer rotation controls share one neutral colour (#276).
- The brand primary is applied at a darker palette step, so brand-coloured text and buttons meet WCAG AA contrast with the stock palette; a custom main colour gets the same darker derivation, though an extreme choice can still fall short (#263).

### Fixed
- Statistics and export dates resolve in the server's local time zone (#265).
- Gallery thumbnail images are pointer-transparent, so every click on a tile opens its document (#235).
- The document filter toolbar wraps on mobile instead of overflowing, and its control heights are level (#67).
- The rows-per-page control wraps onto its own row below 640px (#272).
- Opening a PDF in the document view fetches the file once instead of twice (#247).
- The application no longer hangs indefinitely when the database connection drops or stalls. The PostgreSQL connection now has bounded connect, socket and login timeouts, so a transient database outage surfaces as an error and recovers instead of wedging every request.

### Security
- pdfjs-dist, nanoid and js-yaml bumped past their HIGH-severity CVEs.

## [3.8.2] - 2026-08-04

There is no database migration; the schema level remains 64.

### Added
- A new Branding page in the settings lets an administrator set the application name, logo, favicon, login background and navigation bar colour, pick a main colour that the rest of the interface palette is derived from, and add custom CSS or JavaScript. The navigation bar colour is darkened automatically for dark mode (#57, #241, #261, #262).
- The configured name and logo now replace the product name throughout the interface — the sidebar, mobile drawer, About dialog, settings intro, and the footer that external recipients see on a shared link — and an uploaded background appears on the login page (#256, #258).
- Tag searches support `*` as a wildcard anywhere in a tag term: `tag:invoice*` matches names beginning with `invoice`, `tag:*2026` names ending in `2026`, `tag:*invoice*` `invoice` anywhere in the name, and `tag:inv*2026` names beginning with `inv` and ending in `2026`. An exact tag name takes precedence over a wildcard pattern, and a term made only of asterisks matches nothing. The tags and filtering documentation covers the new syntax (#236, #252).
- WebP images now produce thumbnails, appear in previews and can be included in PDF exports (#233).
- Clicking a thumbnail in gallery view opens its document (#235).

### Changed
- The fullscreen preview scrolls continuously through a PDF instead of showing one page at a time (#237).
- Jetty is updated to 12.1.11 in the published image, alongside patch and minor updates to Jackson, ArchUnit, java-jwt, Bouncy Castle, Caffeine, Swagger and @tanstack/vue-query.

### Fixed
- Database migrations are applied again on hosts whose locale uses non-ASCII digits, such as any Arabic or Persian default. The version number was formatted in the host's digits and then matched against the migration filenames, so nothing matched, no migration ran, and the upgrade reported success anyway. Tag-filtered search failed outright on those hosts for the same reason (#264).
- The document count above the list is pluralised, in every language rather than only in English (#260).
- Dates written into an exported PDF no longer follow the host's calendar. A server set to Thai recorded a document created in 2026 as 2569, and with Thai digits the date was omitted from the file entirely (#257).
- Concurrent file, thumbnail and preview requests no longer cause intermittent server errors. Those responses now carry a valid GMT date in the `Expires` header, so caches no longer reject it (#253).
- File processing no longer fails intermittently on many-core hosts, where a fixed pool of ten database connections could be exhausted. The pool now scales with the application's processing capacity (#230).
- A temporary server error during startup no longer redirects the user to the login page. The application retries once, and reports an error if the server is still unavailable (#245).
- Clicking a link, opening a bookmark or using the browser's Back button while the application is still starting now takes the user to the requested page instead of discarding it (#216).
- Searching for a hyphenated term works again. Any hyphen previously disabled prefix matching, so an identifier containing one was found only by its exact full text (#232).
- Excluding a tag that does not exist no longer returns an empty result list (#248).
- Case-insensitive tag matching now works correctly on hosts configured for the Turkish locale (#236).
- Changing only a tag's colour or parent no longer causes a server error (#236).
- Right-clicking a second time no longer leaves two menus on screen. The document menu closes when a right-click lands outside it, and shift+right-click still reaches the browser's own menu (#234).
- The workflow documentation screenshots show the step panel the text describes (#228).

## [3.8.1] - 2026-08-02

A hygiene and hardening release. There is no database migration; the schema level remains 64.

### Fixed
- Tag menus no longer close immediately when opened while scrolling is still in progress. The two quarantined tag-add tests have returned to the gating suite, alongside a new deterministic regression pair (#213).
- Concurrent deletion of groups that are parents of each other no longer deadlocks. Deletion now acquires locks for the target and its children in a single acquisition, ordered by ascending ID (#217).
- A failing architecture-test run can no longer silently rewrite the baseline of frozen violations (#214).
- The lock-order test fixture now reproduces the inversion deterministically instead of relying on sampling for an event with an approximately 1-in-700 chance (#221).
- Visual-mode end-to-end test runs no longer leave root-owned output directories that break the next host-side run (#219).

### Added
- A one-time repair tool for historically double-encoded file names (`scripts/repair-mojibake.mjs`). It is idempotent, runs as a dry-run by default, changes only rows explicitly approved in a per-row manifest, and applies those changes in a single transaction. The search-index reconciliation post-step is documented. Before release, the tool had already been applied to the maintainer's own production instance, where it repaired 21 stored file names damaged by pre-fix uploads.
- An end-to-end encoding test gate that runs on every build and covers desktop and mobile views. It checks file names and document titles containing umlauts, `ß`, and CJK characters byte-for-byte across the API, document and file lists, the filename tooltip, and search (#143 follow-through).
- CI now checks the end-to-end test tree with TypeScript (#212). Self-tests for the release mirror gates now run in CI through a glob runner (#220).
- A release-time gate verifies that every issue closed in the release delta has a maintainer comment posted after the issue was closed.

## [3.8.0] - 2026-08-01

A minor release. **Five additive migrations apply on first boot and raise `db.version` from 59 to
64**: 060 (explicit document cover), 061 (pending TOTP key), 062 (audit-feed indexes), 063 (duplicate
group-membership repair, then a uniqueness constraint), 064 (inbox `.eml` toggle, seeded off for
existing installations). Take the usual backup first; each migration is retry-safe against a
partially applied run.

### Added

- Email imported into the inbox now keeps the original message. Both ingresses attach the raw
  RFC822 message as a `.eml` file (typed `message/rfc822`) beside the text excerpt the description
  already carried; previously the message itself was parsed and discarded. Existing installations
  keep today's behavior until an operator switches the new inbox setting on — migration 064 seeds it
  off — while a fresh installation gets it on and the explicit upload endpoint always attaches. The
  raw file is attached last, so hitting the quota costs the attachment and never the document. There
  is no retroactive backfill: the source messages are gone (#197).
- The file preview can go fullscreen. The dialog was pinned to a 960px width and 70vh media caps, so
  large PDFs and images stayed small on any screen; its maximize control now lifts both constraints
  while maximized, and the windowed layout is unchanged (#205).
- The document header shows the cover file's thumbnail, with a placeholder tile for documents that
  have no files (#206).
- The grid view gained sorting **and** drag reordering. Files sort by name, date or size with the
  same collation, fields and empties-last behavior the list view applies, or are dragged into a
  persisted order through a dedicated handle. Sorting is transient: drag handles disable while a sort
  is active and clearing it returns to the stored order. Desktop pointer only for now (#211).
- A missing search index is rebuilt automatically at startup. Corruption already recovered itself,
  but a wholly absent index silently became a fresh, empty, valid one — the database kept its
  documents and search simply returned nothing until an admin found the manual reindex endpoint. The
  rebuild fires once, is logged, and is failure-contained so it can never prevent boot (#208).
- Truncated file titles reveal their full name on hover, in both the list and the grid view (#207).
- A document's cover file can be chosen explicitly. The thumbnail was silently recomputed as the
  first file by attachment order, so reordering files changed the cover as a side effect; an explicit
  cover now takes precedence, and a dangling one falls back to the derived first file (#174,
  migration 060).
- A file can be moved to another document, which previously meant download, delete and re-upload.
  The move relinks the file's active version chain in one transaction, so versions, content MACs and
  history survive; both documents are audited and the search index re-points (#175).
- Self-service two-factor enrollment for internal accounts. Enrollment is two-phase — enable
  generates a pending secret shown as a QR code and manual key, and only a verified code activates it
  — so a half-finished enrollment can no longer lock an account. Accounts originating from an
  external identity provider delegate MFA to that provider and are refused enrollment (#169,
  migration 061, ADR-0020, which supersedes ADR-0011 in part).
- A document can be duplicated: a requester-owned deep copy of metadata, description, language,
  readable tags, custom metadata, per-file rotation, the explicit cover and every file (#184).
- A global history view over the existing audit endpoint, with type, class, user and date filters
  AND-composed into every branch of both the fetch and the count. The document Activity tab shares
  the same table and now shows file and comment targets by name instead of raw ids (#177, #195).
- Saved filters gained sorting, name search, rename, and saving over an existing filter (#193).
- A document URL can deep-link one of its files: the content route carries the file id and stays
  synchronized both ways with the preview, and every file action menu gained a copy-link
  control (#192).
- Document rows carry native new-tab affordances — middle-click and ctrl-click navigate, shift plus
  right-click reaches the browser context menu, and the quick menu gained an explicit
  open-in-new-tab entry (#194).
- A relation's direction can be swapped from either side, instead of deleting the link and re-adding
  it from the other document (#191).
- Preview and download are offered from the shared per-file action menu in both the list and the grid
  view (#178).
- The document slide-over gained a Delete action for writable documents (#172).

### Changed

- Zip downloads keep the original filenames. Every entry used to carry a positional index prefix,
  forcing a rename after each download; only real basename collisions now get the smallest free
  ` (N)` suffix (#173).
- Deleting a user requires a reassignment target only when the departing account actually owns
  content — decided under that user's row lock, with the server-side refusal remaining the
  authority (#180).
- The file list flows with the page instead of scrolling inside its own 480-pixel window, and the
  long-deferred column redesign landed with it: the name column ellipsizes against a floor, metadata
  columns collapse as the row narrows, and the action cluster wraps inside its own column so every
  control stays visible and operable at 360px and up (#196, #170).
- The bulk action bar and the document editor share one tag picker, so bulk tagging finally has
  chips, filtering and keyboard reach (#182).
- The audit feed gained two covering indexes, turning both history fetches into pure index scans; the
  un-cursored count keeps its full-scan cost as a known ceiling (migration 062).
- Group membership writes serialize under the group's row lock, and the database now enforces at most
  one active row per (user, group) pair after repairing existing duplicates (#190, migration 063).
- Test and CI hardening: end-to-end teardown moved out of `finally` blocks into a deferred-cleanup
  fixture with a lint rule banning the old shape, the named flake mechanisms behind the rotating
  full-suite failures were fixed, and the forked test JVM is now locale-hermetic (#183, #186, #187,
  #199, #200, #203).

### Fixed

- A healthy search index was deleted and fully rebuilt on **every** boot, for as long as this code
  has existed. Startup constructed the IndexWriter before validating the index, so `CheckIndex`
  always collided with the writer's own `write.lock` and every restart was misdiagnosed as
  corruption; search served nothing while each rebuild ran, and the validation itself never actually
  executed. Validation now runs before the writer is constructed (#222).
- Starting a workflow route while a group was being deleted could strand a step silently: the
  deletion's cancel-scan saw only persisted rows and the raced step's ACL grant checked nothing.
  Route start now locks GROUP targets, the deletion side reads the group for update, and every
  multi-group acquisition follows one ascending order (#202).
- The tag menu's filter threw in the console when the popover was dismissed by its own
  scroll-into-view before PrimeVue's unguarded 1ms focus timer fired (#204).
- The published `docs-importer` image crashed with `MODULE_NOT_FOUND` on every documented
  invocation — the build stage copied only `main.js`, and no CI job built the image. It now ships its
  complete require graph and is smoke-built in CI by a job that provably fails on the old
  Dockerfile (#201).
- The document header remembered a failed cover thumbnail forever, so rotating a file away from a
  failed angle and back to it left a permanent placeholder on a document with a perfectly servable
  cover. A changed candidate URL now clears the failure record and makes one honest retry (#206).
- A deep link to a file could be lost when it overtook the router's still-settling first navigation;
  the end-to-end suite now serializes on that first navigation so the class fails by name (#215). The
  remaining product-side window is tracked in #216.
- A tag created concurrently with its owner's deletion could commit active under a soft-deleted
  user — invisible to reassignment and eligible for the storage purge, the historical tag-loss class.
  Tag creation now acquires the active owner row for update and fails closed (#185).
- Deleting a principal could deadlock against workflow route creation: self-delete took tag locks
  before the document locks the same transaction needed later, while tag linking held documents and
  waited on tags. Both delete paths now lock documents in one ascending sequence before any tag lock,
  and route start resolves and locks its targets before taking its document lock (#189).
- Previews refresh automatically when file processing finishes, instead of caching the placeholder
  raster until a manual reload (#176).
- The preview dialog offered two download controls for a file with no preview; the footer link is now
  the single download affordance (#181).
- PrimeVue's built-in strings — confirm Yes/No across every dialog, password strength,
  empty-dropdown messages, the date picker — follow the active locale instead of staying English in
  every other language (#168).
- The tag filter is focused as soon as tag editing opens, in the quick menu and in the slide-over, so
  tags can be added keyboard-only (#171).
- A successful file move left its dialog up, pointer-blocking the app until three cache refetches
  completed, and a failed refetch never closed it at all (#175).

### Security

- Jetty moves to **12.0.37 in both pins**. The pom property governs only the embedded dev server;
  production downloads jetty-home from the Dockerfile's own version and checksum pins, a divergence
  nothing guarded — a future Jetty CVE fix applied to the pom alone would have been inert in the
  shipped image. A new mirror gate (`scripts/check-jetty-version.sh`) now holds the two pins equal.
- Hibernate moves to 6.6.54 and Jersey to 3.1.11. Jersey stops there deliberately: 3.1.12's test
  bundle references an unpublished artifact. H2 stays on the 2.3 line because 2.4 drops `DATETIME`
  (#218). PrimeVue moves to 4.5.5, the final MIT-licensed release, also a deliberate stop.
- `postcss` is bumped past GHSA-r28c-9q8g-f849 (HIGH, source-map path traversal), transitively via
  Vite and `@vue/compiler-sfc`.
- The importer's glob consumers move onto the patched `brace-expansion` line — `minimatch` to the
  major that consumes it natively, and `recursive-readdir`'s embedded `minimatch@3` chain collapsed
  onto the same hoisted copy — with a functional filter suite pinning every surviving glob path and
  no scanner suppression added (#198).

## [3.7.2] - 2026-07-23

No database migration required; `db.version` remains 59 (unchanged from v3.7.1).

### Security

- Updated Jetty from 12.0.34 to 12.0.36, fixing CVE-2026-10050 (Digest Authentication bypass, HIGH).
- Updated `brace-expansion`, `dompurify` (3.3.3 → 3.4.12), and the `esbuild` dependency through Vite (7.3.5 → 7.3.6) to address high-severity npm advisories.
- A low-severity `quill` advisory remains open because no upstream fix is available. Server-side sanitization of relevant XSS payloads is now covered by a regression test (#166).

### Fixed

- Fixed a rare race condition that could leave a shared tag with no user able to edit it when an account was deleted at the same time as another user's write access was revoked (#133).
- Attachments with the same display order now appear in a consistent sequence across page loads (#164).
- Completed missing French, Russian, Simplified Chinese, and Traditional Chinese translations in the inbox settings.

### Changed

- Attachment previews now load in controlled batches, with visible items prioritized. This reduces browser and server load for documents with many attachments (#165).
- German translations now consistently use informal address (`du/dein`) instead of formal address (`Sie/Ihr`) (#163).

## [3.7.1] - 2026-07-21

A patch release with one additive database migration (`db.version` 58 → 59) that re-runs cleanly.

### Added

- In-app file preview: opening a document or file now shows it inside the app, using web-size rendering for images, the built-in PDF viewer, extracted text where available, and an explicit "preview unavailable" state otherwise. Only controls labelled Download fetch the original file (#144).
- Crash-safe file processing: a durable per-file completion marker and startup reconciliation service re-derive a file's text extraction, search-index entry, thumbnail and automatic tags if a hard shutdown interrupts processing after an upload is saved. Replays never send a duplicate webhook. Recovery covers first-time post-upload processing; migration 059 (#159).
- The local login path is now documented, including the `?local=1` parameter, the "Use a local account" link, and behavior when the identity provider is unreachable (#157).
- The optional `docs.oidc_end_session_endpoint` system property pins the OIDC logout endpoint for deployments that avoid outbound discovery (#156).
- The inbox settings endpoint now accepts an optional `dedicatedFolder` acknowledgement, required before the import will issue a folder-wide expunge on servers without UIDPLUS (#150, #160).

### Changed

- The German interface now uses natural, informal German across the settings, admin and dialog prose (about 75 strings). The i18n parity check now also enforces balanced HTML markup in every locale (#149).
- The duplicate-detection master key now requires an explicit encoding prefix: `hex:<hex>` or `base64:<base64>`. A bare value is ambiguous and is rejected, leaving the feature off (#160).
- CodeQL baseline lifecycle: triaged alerts are dismissed with the baseline's own reasons, a nightly job warns before triage expiry, the refresh tool degrades per entry instead of refusing the whole baseline, and a pre-push gate detects when a code change moves a triaged line (#138, #158).

### Fixed

- Uploads with an RFC 5987 `filename*` header no longer have their already-decoded name corrupted by the filename repair introduced for mojibake plain filenames (#148).
- OIDC logout now reaches the provider's `end_session_endpoint` even when all four endpoints are configured explicitly. The discovery document is fetched on demand with a bounded timeout, falling back to local-only logout on any failure (#156, reported in #155).
- Inbox import no longer fails on a message without a `From` header; it uses the unknown-sender fallback (#150, #160).
- A standalone file attached to a document now gets its duplicate-detection MAC computed immediately on attach instead of waiting for the periodic backfill (#150, #160).
- A guard test now reports a verdict instead of crashing with a NullPointerException when a javadoc ends in a parenthesized construct (#161).

### Security

- The destructive browser test harness now refuses to run without an explicit opt-in acknowledging a disposable target, and purges everything it seeds — including from the recycle bin — even when interrupted (#154).
- Inbox import no longer issues a generic folder-wide IMAP `EXPUNGE` on servers without `UIDPLUS` unless the operator has acknowledged that the folder is dedicated (#150).
- Dependency updates: axios 1.18.1 (GHSA-gcfj-64vw-6mp9) and the importer's transitive js-yaml 3.15.0 (CVE-2026-59869).
- The two published security advisories now list 3.7.0 as the patched version (#153).

## [3.7.0] - 2026-07-20

A minor release. No database migration (db.version stays 58).

The version moves to 3.7.0 rather than a further 3.6.x patch to reflect the size of the line
it closes. Between 3.6.1 and 3.7.0 the fork gained server-side dark mode, a fully pageable
activity log, translation parity for every shipped locale, credential-epoch invalidation and
API-key revocation, the `?share=` access-control fix and CSRF enforcement — 109 commits across
six database migrations. That is a feature release under semantic versioning, and the number
now says so.

### Changed
- The About dialog's "What's new" highlights now describe the 3.7 line instead of the 3.6.0 one.
- Release tooling: a pre-push hook runs the four "mirror" gates — OpenAPI spec parity, locale key parity, db.version overlay parity, and version literals — that previously ran only in the CI build job. Each compares a hand-maintained file against its source of truth and so cannot be failed by a unit test; running them at push time catches drift before it becomes a failed release build.

### Fixed
- The dark-mode class is now cleared on logout, so a theme seeded from one account's server-side preference can no longer follow the next user to log in on a shared browser. A device's own explicit choice is preserved.
- Uploaded API documentation now lists the audit-log pagination parameters (`limit`, `before_date`, `before_id`) and the dark-mode preference field, which were added to the REST resources in 3.6.7 without being mirrored into the published OpenAPI spec.

### Security
- Matrix parameters are stripped before the CSRF filter matches its mutating-GET inventory. JAX-RS ignores matrix parameters when selecting a resource method, so `GET /api/user;x=1` reached the same handler as `/api/user` while failing the filter's literal path comparison — letting a mutating GET skip token and Origin evaluation even under enforcement. Only the GET inventory was affected: every non-safe method was already unconditionally evaluated, so the reachable impact was refreshing a victim's session clock or forcing an export permit, not data disclosure or modification.

## [3.6.7] - 2026-07-20

A bug-fix and enhancement release. Database migration to version 58 (a nullable per-user
dark-mode preference column on the users table; additive, so a rollback to 3.6.6 is safe).

### Added
- Dark mode is now a per-user preference persisted server-side: the choice seeds a fresh device on login, while the on-device toggle always wins locally (#147).
- The document activity log is fully pageable via a "load older" control (keyset pagination on a stable order), instead of only ever showing the newest 20 entries (#139).
- Full translation parity for every shipped locale — Greek, Spanish, French, Italian, Polish, Portuguese, Russian, Albanian, and Simplified & Traditional Chinese are now complete, and the file-upload "Choose" button is localized (#146). The ten machine-translated locales await native-speaker review.

### Fixed
- Uploaded file names containing non-ASCII characters (e.g. umlauts) or a literal `+` are now stored correctly instead of as mojibake; already-stored names are unaffected (#143).
- The right-click tag menu reflects the current tags immediately after an add/remove, instead of showing a stale snapshot from when the menu opened (#142).
- The reassign and clean_storage batch operations now acquire document and tag row locks in the same order as the tagging path, closing a latent deadlock class (#137).

## [3.6.6] - 2026-07-19

A security and bug-fix release. No database migration (db.version stays 57).

### Security
- Fixed an unauthenticated access-control bypass via the `?share=` request parameter (CVE-2026-50885, CVE-2025-11853). The share value was trusted as an ACL target without validation, so `?share=admin` matched the reserved administrator ACL name and skipped the permission check, returning any document — its files, PDF export, ZIP download, and comments — to an anonymous caller by id. The parameter is now honoured only when it resolves to a genuine active share (share ids are server-generated random UUIDs, so a reserved name or another account's id can never match); legitimate share links are unaffected.
- The related-documents list is now filtered by the caller's read permission, so a related document a user cannot read no longer leaks its title through another document's relations (#140).

### Fixed
- The inbox auto-import tag can now be cleared: re-saving the inbox configuration with an empty tag removes it, where previously an empty tag was ignored and the tag could never be removed once set (#141).

## [3.6.5] - 2026-07-19

The whole rc.1–rc.8 candidate train plus a final ACL-hardening batch, released as one version. Five database migrations this release: db.version moves from 52 to 57. `dbupdate-053` adds the IMAP exactly-once import-receipt table and seeds the global storage-quota lock sentinel; `dbupdate-054` adds a per-user preferred-locale column so the interface language can be remembered server-side; `dbupdate-055` adds the credential-epoch columns to users, session tokens, and API keys, adds account-origin integrity constraints, and forces every existing credential to re-authenticate once on upgrade; `dbupdate-056` adds a covering index for the global storage-quota scan; `dbupdate-057` adds a nullable per-file content-MAC column and index for duplicate detection. All migrations are additive and portable across PostgreSQL 17 and H2, and each re-runs cleanly after a partial apply. The content-MAC column stays empty (and duplicate detection stays off) unless a deploy-time master key is supplied, so an existing install upgrades with no behaviour change.

### Added
- A grid-or-list file panel for a document's files, with a remembered per-user view, inline rename, and drag-to-reorder; the file list APIs now also return each file's creator and creation date (#58).
- A PDF page organizer: reorder, rotate, and delete pages of a PDF and save the result as a new file version, through a server-side page-operations endpoint (#73).
- A tag permissions and ownership editor: manage who can read and write a tag and hand a tag's ownership to another account, with a race-safe guard that stops a tag from being left with no owner or no editor (#88).
- Document download and account export: download a multi-file document or a selection of documents as a single ZIP, and export all of your own documents from account settings as a backup archive (#89).
- Upload a new file revision from the UI: replace a file with an updated copy that is stored as the next version of that file instead of an unrelated new file, and dropping a same-named file now offers add-as-new-version, keep-both, or cancel (#117).
- Per-upload duplicate detection: an upload whose contents match an existing file in the same document is flagged as a likely duplicate. It is opt-in and privacy-preserving — it uses a per-document keyed MAC (never a raw hash), and it stays entirely off unless the operator supplies a `DOCS_DEDUP_MASTER_KEY` (or `DOCS_DEDUP_MASTER_KEY_FILE`) of at least 32 bytes at deploy time; a missing or too-weak key leaves uploads unchanged (#119).
- A readable, filterable document activity log: each entry shows a localized event-type label and its date at the normal text size, and the tab can be filtered by event type (#113).
- Tag colors now appear on the search filter chips, not only on tags already assigned to a document (#115).

### Changed
- The interface language is now remembered per user on the server, so it follows the account across devices and sessions instead of living only in the browser (#82).
- ODT and DOCX to-PDF conversion now uses OpenPDF 2.0.2 in place of the transitive iText 2.1.7, removing CVE-2017-9096 (XXE in iText's XML parsers, unfixed in that lineage) with no change to the conversion behaviour (#105).
- A hardened CI security and coverage gate stack: dependency and container-image CVE scanning, CodeQL static analysis against a governed baseline, coverage gates, and exact-digest image promotion so only the exact artifact that passed the gates is published — and the full real-browser regression suite is now required before every release tag (#76, #104, #105).

### Fixed
- Storage cleanup (`clean_storage`) is now correct under concurrent runs: the on-disk sweep runs entirely outside the database transaction, concurrent runs no longer double-count reclaimed files, and the global storage quota now counts the bytes still held by soft-deleted "ghost" users; a covering index keeps the global-quota scan fast while it holds its lock (#79, #99, #103, #106).
- ACL and tag ownership stay correct when a user is deleted: ACL grants are serialized so a tag keeps at least one editor through a deletion, every tag the departing user owns is reassigned (not only the ones currently linked to a document), and ACL rows left pointing at a soft-deleted user are excluded from the tag and holder counts so an orphaned grant can no longer mask a sole-editor condition (#121, #122, #134, #135).
- The PDF page-operations endpoint now reports infrastructure, quota, and error conditions with the correct HTTP status instead of a misleading one, and a page-operation new version keeps the document's OCR language instead of losing it (#124, #126, #129).
- A file uploaded with no filename is now stored with an empty name instead of failing with a server error, and the file panel and API clients handle a null file name throughout (#131, #132, #136).
- The LDAP settings form now populates its stored host, port, base DN, and filter even when LDAP is currently disabled, instead of appearing wiped (#83).
- Inbox import survives a batch that contains several messages from the same sender address instead of aborting the sync (#116).
- Clicking a tag in the sidebar now filters by that exact tag name when one matches, so the result no longer includes documents whose tags merely start with the clicked name and no longer exceeds the count shown next to the tag (#114).
- Gallery thumbnails recover on their own from a transient load error instead of staying blank (#80).
- Assorted mobile layout glitches: the tag-create and metadata buttons and the tag-overflow popover no longer collide or get clipped on narrow viewports (#86, #118).
- A broad test-stabilization sweep removed the timing-related flakiness in the backend and end-to-end suites (deterministic per-test application-context lifecycle, quiesced async processing before observations, per-run test isolation, and de-flaked mobile e2e specs), so the suite no longer fails on races rather than real regressions (#81, #85, #94, #101, #130).

### Security
- CSRF protection infrastructure is now present. It runs in report-only mode by default: the filter fully evaluates every state-changing request and logs a structured would-block record when the proof is missing or wrong, but it never rejects a request unless enforcement is switched on with `DOCS_CSRF_ENFORCE=true` (environment variable) or the `docs.csrf_enforce` system property. See `docs/csrf.md`.
- Authentication was substantially hardened. A per-user credential epoch stamps every session token and API key at creation and honours it only while it still matches the user's current epoch, so a single epoch bump revokes every credential that account holds at once; password recovery, an admin password reset, disabling an account, and deleting a user now all revoke sessions and API keys immediately instead of leaving them live (#96, #97, #108, #110). Authentication is partitioned by account origin: an OIDC- or LDAP-provisioned account can no longer sign in (or mint an API key) with a local password, closing a path where a recovered or admin-set password bypassed the identity provider and its MFA, and the TOTP-disable reauthentication now routes through the same origin-aware check (#98, #109, #111).
- Password recovery, login throttling, and session revocation were fixed: the forgot-password endpoint could mint a recovery key for an arbitrary account (now a generic, timing-matched response whether or not the account exists); the login rate-limiter was unbounded and spoofable through `X-Forwarded-For` (now a bounded, per-account/per-network throttle behind a single trusted-proxy-aware address resolver); and a lost-password or admin reset now revokes every session while a self-service change rotates the current session only.
- Concurrent uploads can no longer bypass the storage quota: the quota check and update were an unprotected read-modify-write that let two uploads both pass and undercount usage; reservations now take place under portable pessimistic locks in one canonical order before any file is written (#92).
- IMAP inbox import is crash-safe and exactly-once: each message is imported in its own transaction with a durable receipt and the source message is only expunged after commit, so a crash or a single bad message can no longer permanently lose mail or roll back the whole batch, and network I/O no longer runs inside an open transaction (#90, #91).
- A zip-slip path-traversal weakness in the document ZIP download was fixed.
- The above resolve several privately-reported advisories, including an OIDC local-credential authentication bypass, the download zip-slip, missing session revocation on password reset, login rate-limiter spoofing, and issuance of a recovery token for an unauthenticated arbitrary account.

### Documentation
- New `docs/csrf.md` documenting the CSRF mechanism and the credential-precedence model; corrected README build and release instructions (#87); and a documented CI build/publish pipeline (`docs/ci-pipeline.md`).

## [3.6.0] - 2026-07-13

Three database migrations this release: db.version moves from 49 to 52. `dbupdate-050` adds a case-insensitive unique index on active usernames, so verbatim OIDC provisioning relies on a database-level constraint instead of a race-prone application precheck (it aborts with a clear failure if duplicate active usernames already exist); `dbupdate-051` adds the storage-cleanup run-protocol table; `dbupdate-052` adds a single-run lock sentinel for storage cleanup. All portable across PostgreSQL 17 and H2 2.3.232.

### Added
- Reassign a deleted user's documents to a chosen user instead of trashing them: deleting a user can hand their documents to another account, and the files stay readable to the new owner without any re-encryption (#55).
- A storage-cleanup dry-run: admins preview exactly what would be deleted and how much space would be reclaimed before running it, every run is recorded, and genuine on-disk orphans (files with no database row, safely older than a day) are reclaimed as well (#60, #72).
- Optional verbatim OIDC usernames: an admin can opt in to using the OIDC `preferred_username` claim verbatim as the account name (#59). See ADR-0018.
- Custom application title and favicon per instance, so each deployment can carry its own branding (#57).
- A settings landing page with a grouped settings navigation, so settings open on an overview instead of jumping straight into the account page (#64, #61).
- A configurable number of documents shown per page, plus a right-click menu to edit a document's tags directly from the gallery view (#52, #50).
- The running application version is shown at the bottom of the settings navigation (#62).

### Changed
- Document search now matches partial words and tolerates small typos, so a partly-correct term still finds documents (#53).
- The application now builds and runs on Java 25 (LTS) (#56).
- Faster initial load: the frontend is code-split so the theme presets and the PDF viewer load on demand, cutting the initial bundle by roughly 70% (#77).
- The tag tree now shows a rolled-up document count that includes documents on nested tags (#66).
- Expanded automated testing: a full mobile-viewport end-to-end suite, English/German visual-regression checks, a real-browser smoke suite in CI, and a nightly regression monitor.

### Fixed
- Storage cleanup now completes reliably: it clears every restricting foreign-key reference into a soft-deleted document or user (a still-referenced file, comment, tag link, route step, or auth token) before deleting, so the purge no longer rolls back wholesale; it deletes files only after the database change is committed, so a concurrent upload or restore cannot lose its bytes; it reclaims the storage quota held by the purged files; and it serializes concurrent runs (#54, #69, #74).
- Deletion side-effect events (webhooks, search de-indexing) no longer fire when the request that triggered them rolls back (#63).
- The document count in the search bar no longer appears twice under German and several other locales, and a parity check now guards against duplicated translation placeholders (#19, #75).
- The rich-text editor no longer shows doubled list markers, and the right-click tag menu no longer gets cut off — it is now a compact popover with a search field and the most-used tags (#70, #71).
- Assorted mobile and slide-over layout glitches: the header action icons and the slide-over title no longer overlap on narrow screens (#67, #68).

## [3.5.2] - 2026-07-12

One database migration this release: db.version moves from 48 to 49 (`dbupdate-049` adds `FIL_ROTATION_N` to store per-file rotation).

### Added
- Persistent PDF and image rotation: rotation chosen in the document viewer is now stored per file and applied whenever the file is served or thumbnailed, so it survives reloads, sessions, and other viewers — extending the previous view-only rotation (#35). It is non-destructive: the original uploaded bytes are never rewritten and OCR is not re-run; only the derived web and thumbnail rasters are regenerated from the original and rotated.
- Real-browser (CDP) harness coverage for the 3.5 features — favorites, gallery view, the admin statistics dashboard (including a non-admin 403 check), rich-description sanitization, and persisted rotation — plus index-timing hardening for the existing document-search and open checks.

### Changed
- User storage quota is entered and displayed in gigabytes (on the same binary unit basis as the size shown elsewhere) instead of raw bytes (#49).

### Fixed
- Storage cleanup (`/app/batch/clean_storage`) no longer aborts wholesale: a soft-deleted file still referenced by a document's primary-file pointer (a RESTRICT foreign key) rolled back the entire purge and reclaimed nothing; the purge now clears those pointers before deleting the files, on both PostgreSQL and H2 (#54).
- The rich-text description editor's toolbar is now themed for dark mode: the toolbar icons, the format-picker dropdown, and the link-edit tooltip previously kept the editor library's hardcoded light-theme colors, rendering low-contrast or as bright popovers against a dark background (#38).
- The custom footer links are aligned (centered below the card) on the login/front page instead of floating beside it (#48).

## [3.5.0] - 2026-07-12

Two database migrations this release: db.version moves from 46 to 48 (`dbupdate-047` adds the personal-favorites table; `dbupdate-048` widens `DOC_DESCRIPTION_C` from 4000 to 50000 characters).

### Added
- Personal favorites: star and unstar documents, filter the document list to just your favorites, and star a document directly from its gallery card (#41).
- A gallery view mode for the document list that lays documents out as thumbnail cards (#39).
- Document descriptions are now authored in a rich-text editor with a formatting toolbar (headings, bold, italic, underline, strikethrough, ordered and unordered lists, links, blockquote, and code blocks). The stored length rises from 4000 to 50000 characters (#38).
- An admin statistics dashboard summarizing documents, storage, users, and activity (#40).

### Changed
- **API contract:** document descriptions are now stored as sanitized HTML — descriptions are sanitized server-side on every write. A `description` submitted to `PUT /api/document` or `POST /api/document/{id}` (or arriving via EML/inbox import) is reduced to an allowlist of formatting HTML before storage — any markup outside that set (scripts, styles, iframes, event handlers, non-`http(s)`/`mailto` URLs, arbitrary inline styles) is stripped. A raw description larger than 100000 characters is rejected; the stored sanitized result must be ≤ 50000 characters. API clients therefore always read back sanitized HTML.
- The About dialog's "What's new" heading now tracks the project's MAJOR.MINOR version rather than the exact patch version, so a patch release no longer needs to touch the curated highlights.

### Security
- Closed the latent stored-XSS surface on document descriptions: HTML was previously stored raw and sanitized only at render time (leaving third-party API consumers unprotected). Server-side HTML sanitization now happens at write time through a single chokepoint covering every description writer, with the entity-write boundary re-sanitizing as an intrinsic guard. Render-time DOMPurify is retained as a permanent defence-in-depth layer (#38).
- **Legacy data:** rows written before this release were stored raw and are NOT migrated; the write-time invariant covers descriptions written from this release onward, and an existing row is re-sanitized the next time its document is edited. The render-side DOMPurify layer therefore remains mandatory for all rows.

## [3.4.1] - 2026-07-12

No database migration this release: db.version stays at 46. A patch release folding in five fixes surfaced by the post-3.4.0 audit, plus extended end-to-end coverage and a hardened test harness.

### Added
- End-to-end coverage for four previously unexercised surfaces: API keys are proven to authenticate requests (bearer accepted; anonymous, garbage, and revoked rejected), webhook delivery is observed end-to-end (registration must succeed and the delivery is asserted as a POST carrying the created document id), the German language switch renders real `de.json` strings and persists, and the dark-mode toggle is verified by computed style rather than class name.
- Security overrides on six provably-anonymous API operations so the OpenAPI spec and Swagger UI stop misrepresenting the public surface.

### Changed
- The e2e harness rejects a reused WAR whose version mismatches the pom (`E2E_ALLOW_STALE_WAR=1` overrides) — a stale WAR had silently produced bogus failures under newer specs; screenshot regeneration is gated behind `E2E_UPDATE_SCREENSHOTS=1` so verification runs no longer dirty the tree.

### Fixed
- Storage purge no longer aborts wholesale: `T_SAVED_FILTER`'s `ON DELETE RESTRICT` foreign key made `/app/batch/clean_storage` stop all reclaim once any soft-deleted user had ever saved a filter; the purge now deletes those filters in the same transaction before the user hard-delete.
- The OIDC settings admin form clears the entered client secret after a successful save instead of keeping it revealable and resendable.
- The About dialog's "What's new" highlights, frozen at 3.1.0 while the app shipped 3.4.0, now reflect the 3.4 release in English and German, with a guard test pinning the highlights version to the pom so they can never silently go stale again.

### Security
- OIDC logout now binds the stored ID token to the configured client: `resolveLogoutUrl` requires the token's audience to contain the configured `client_id` in addition to matching the pinned issuer, falling back to local-only logout on a mismatch exactly like an issuer mismatch — closing the advertised provider-binding contract.

## [3.4.0] - 2026-07-11

Three database migrations this release: db.version moves from 43 to 46 (`dbupdate-044` adds the saved-filters table; `dbupdate-045` widens the config value column; `dbupdate-046` pins the OIDC provider on in-flight login state).

### Added
- `/apidoc` serves an interactive API reference again — a hand-authored OpenAPI 3 specification covering every endpoint with a vendored Swagger UI, no runtime dependency added to the WAR, and a CI check that fails the build if the spec drifts from the resources (#15).
- Tag chips in the document list, overflow popovers, and the document view filter the list when clicked (#34).
- View-only rotation controls for PDF and image previews; rotation composes with a page's intrinsic orientation and is not persisted (#35).
- A "Related documents" section on the document view to add and remove document-to-document relations (#36).
- Per-user saved filters: name a tag/text/workflow filter combination and re-apply it from the search bar (#42).
- Configurable footer links (imprint, privacy, terms, documentation) shown in the app shell and on the login screen, managed by an admin (#43).
- An admin screen to manage OIDC provider and claim settings, backed by the database with system-property fallback so existing deployments are unaffected until saved (#44).

### Changed
- Storage quota is editable after user creation and shown as an explicit field in both the create and edit dialogs (#37).
- OIDC configuration resolves from the database first, then system properties, then built-in defaults, through a single accessor; a change is picked up by the next login without a restart. See ADR-0016.
- ESLint now covers TypeScript files, which previously matched no configuration and went unlinted (#45).

### Fixed
- Editing a document no longer re-submits incoming relations as outgoing ones, which had created a spurious reverse relation on every save (#36).
- Assorted test-infrastructure papercuts from the v3.3 cycle: temp-file leak checks, an embedded-LDAP port race, GreenMail teardown, and a UserInfo response byte cap (#45).

### Security
- OIDC configuration is read as a single consistent per-request snapshot on login, callback, and logout. The OIDC flow is bound to the provider that started it: logout only sends the stored ID token to a provider whose issuer matches the token, and a callback whose provider changed since login is rejected before the code is exchanged — so a live provider switch cannot disclose a token or authorization code to a different provider. The client secret is write-only through the admin API. Identity binding, username derivation, the eligibility check, and fail-closed rules remain non-editable behavior, per ADR-0015.
- Footer-link URLs are validated as http(s) only, rejecting `javascript:`, `data:`, and scheme-relative values.

### Documentation
- A full `docs/` tree covering installation, configuration, all authentication flows, workflows, vocabulary, tags and filtering, documents, sharing and permissions, the admin surface, and the REST API — illustrated with real screenshots and a cookbook of end-to-end recipes, and mirrored to the GitHub wiki on release.

## [3.3.0] - 2026-07-11

No database migration this release: db.version stays at 43.

### Added
- Configurable OIDC claim names via the `docs.oidc_username_claim` and `docs.oidc_email_claim` system properties, plus an optional `docs.oidc_userinfo_endpoint` with UserInfo fallback for providers whose ID tokens carry only minimal claims, such as Authelia 4.38+ (#21).
- Renaming or deleting a vocabulary entry now warns with the number of documents referencing it (#29).

### Changed
- Loading placeholders are now content-shaped skeletons instead of generic spinners; the text-processing status keeps an accessible live label (#32).

### Fixed
- The facet view no longer freezes the browser on trees with hundreds of nested tags: child arrays are capped at 20 entries — the top co-occurrences plus an overflow node when truncated — and the tree build is memoized (#12).
- Navigating back from a document view no longer loses the "Assigned to me" filter, including when the document view is the cold-load entry point (#28).
- The route-model validator no longer accepts SHARE step targets (#30).
- Renaming a group no longer leaves stale names in route-model step targets: existing models are repaired under symmetric row locking, and route-model create and update now share one locked write path (#31).
- Eliminated a port race in the test SMTP server by switching GreenMail to dynamic ports (#33).

### Security
- OIDC logins without a `sub` claim are rejected; previously each such login provisioned a new unbound user.
- An attempted-but-failed UserInfo fetch (including a `sub` mismatch) rejects the OIDC login.
- Concurrent first OIDC logins for the same identity converge on a single account.
- A temporarily absent email claim can no longer overwrite a user's stored email address.

### Documentation
- Rewrote the README's OIDC identity and provisioning section (identity is issuer + `sub` only) and added an oauth2-proxy integration guide.

## [3.2.2] - 2026-07-10

### Added
- Admins can disable and re-enable user accounts from the settings UI, not just delete them (#17).
- Document-list rows open the full document view on double-click (#11).
- Overflow document tags (beyond the first three) collapse into a focusable "+N" popover (#24).
- Filter box on the document-edit and tag-edit tag pickers; selected document tags render as colored chips matching the badges used elsewhere (#14, #23).

### Changed
- Two-factor (TOTP) users can now sign in through the Vue web UI: an OTP field appears after the password step and the login is resubmitted with the code (#18).
- Admin and settings pages render wider (#25).
- Extracted the remaining hardcoded UI strings (tag-tree "Tree"/"Facets" toggle, tag-mode "AND"/"OR" toggle) into i18n keys with English and German translations (#16).

### Fixed
- Disabled users are now denied at every authentication path — login, session-cookie reuse, API key, and OIDC — closing a gap where a disabled account could still be issued a token (#17).

### Security
- The login rate-limiter now counts a wrong TOTP code toward lockout. Previously the counter was cleared before the TOTP step, letting an attacker who already knew the password brute-force the six-digit code (#18).

### Documentation
- Added a "System properties (JVM `-D`)" section to the README documenting `docs.logout_url`, `docs.header_authentication_trusted_proxies`, `application.mode`, and `docs.home` (#20).

## [3.2.1] - 2026-07-10

Reinstates the document workflow/routes and vocabulary features as first-class,
UI-complete capabilities (retired in 3.0), adds a VOCABULARY custom-metadata field
type, and surfaces six previously UI-less backend features. Supersedes ADR-0004/0005
(see ADR-0014). **3.2.0 was tagged but never deployed; 3.2.1 is the shipped release.**

### Added
- Workflow/routes: admin route-model editor with ACL sharing; a document workflow tab (start / validate / approve; reject halts the route; per-route history); `ROUTE_*` webhook events.
- Vocabulary: admin CRUD, Dublin Core document dropdowns, and a VOCABULARY custom-metadata type with value validation.
- Remnant UIs: SMTP and inbox-scan settings, self-service sessions, monitoring log viewer, clean-storage, EML import.

### Changed
- db.version 41 → 43 (migrations 042 + 043, additive, verified on populated PostgreSQL 17).

### Fixed
- Fixed a pre-existing ACL target-resolution fall-through.

### Security
- Route lifecycle hardening (reviewed as new attack surface): atomic start (document-row lock + trashed-doc rejection), complete ROUTING-ACL cleanup on principal/user deletion, single document-before-route lock order, null-transition standard for system-ended steps, HTML-escaped notification emails.

## [3.1.0] - 2026-07-09

### Added
- LDAP authentication reinstated (reverses the 3.0.0 retirement per ADR-0013) and hardened beyond upstream: case-collision provisioning guard (PostgreSQL), 5s connect / 10s response timeouts on the login path, new admin settings UI with app-wide admin route guards.
- Independent real-Chrome CDP e2e harness alongside the 13-spec Playwright suite in CI.

### Changed
- Config secrets are now write-only: the LDAP, SMTP, and inbox config GETs no longer echo stored passwords; all three POSTs treat an empty password as "keep existing" (LDAP returns `admin_password_set` instead of the secret).
- Additive DB migrations 040 (tag-facet index) and 041 (`USE_LDAP_B` column) run automatically on first boot; db.version 39 → 41.
- Packaging: single JCL provider in the WAR (commons-logging excluded at both leak paths), parsson aligned, README env-var docs completed.

### Fixed
- LDAP login-path cursor leak.
- Filter state survives navigation to Settings and back; transient tag-list failures can no longer rewrite deep-link URLs; the last tag is removable in single-document edit; What's-New refreshed for 3.1.

### Security
- Trash purge now reclaims storage quota for collaborator files stranded by owner deletion (data-loss fix).
- Test integrity: PostgreSQL reset-extension host allowlist (strict loopback-literal check), exact db-version CI gate, fully ephemeral test ports, falsifiable env-precedence tests.

## [3.0.0] - 2026-07-09

First release under the unified 3.0.0 version. **Breaking** — run `pg_dump` before
upgrading; see `RELEASE-NOTES-3.0.0.md` and `UPGRADING-3.0.md`.

### Added
- Frontend test harness (Vitest) and CI guardrails (db-version consistency, version consistency).

### Removed
- Retires workflow/routes, vocabulary, and LDAP authentication (destructive migrations 037–039) and the bearer-JWT filter.

### Security
- Removing the bearer-JWT filter closes an SSRF.
- Hardens webhook egress (SSRF), `/document/export` (DoS), OIDC, temp-file cleanup, and password-recovery tokens.

## [2.9.0] - 2026-07-09

Wave 1 fork remediation: launch-blocker security and integrity fixes.

### Fixed
- SEC-02: renaming or deleting a file requires WRITE on the parent document, not READ.
- SEC-04: editing tags on a shared document preserves tags the editor cannot see.

### Security
- SEC-01/NF-01: empty-trash is ownership-scoped — no cross-owner permanent delete; quota events attributed to the owner.
- SEC-03: tag stats/facets/co-occurrence scoped to the caller's ACL (no cross-user tag or count leak).
- SEC-05: database migrations fail fast (rollback + boot refusal) instead of booting on a partial schema.
- TST-07/08: PostgreSQL Testcontainers guardrail runs the real migrations on real PostgreSQL in CI.

[Unreleased]: https://github.com/fmaass/teedy-docs/compare/v3.8.11...HEAD
[3.8.11]: https://github.com/fmaass/teedy-docs/compare/v3.8.10...v3.8.11
[3.8.10]: https://github.com/fmaass/teedy-docs/compare/v3.8.9...v3.8.10
[3.8.9]: https://github.com/fmaass/teedy-docs/compare/v3.8.8...v3.8.9
[3.8.8]: https://github.com/fmaass/teedy-docs/compare/v3.8.7...v3.8.8
[3.8.7]: https://github.com/fmaass/teedy-docs/compare/v3.8.6...v3.8.7
[3.8.6]: https://github.com/fmaass/teedy-docs/compare/v3.8.5...v3.8.6
[3.8.5]: https://github.com/fmaass/teedy-docs/compare/v3.8.4...v3.8.5
[3.8.4]: https://github.com/fmaass/teedy-docs/compare/v3.8.3...v3.8.4
[3.8.3]: https://github.com/fmaass/teedy-docs/compare/v3.8.2...v3.8.3
[3.8.2]: https://github.com/fmaass/teedy-docs/compare/v3.8.1...v3.8.2
[3.8.1]: https://github.com/fmaass/teedy-docs/compare/v3.8.0...v3.8.1
[3.8.0]: https://github.com/fmaass/teedy-docs/compare/v3.7.2...v3.8.0
[3.7.2]: https://github.com/fmaass/teedy-docs/compare/v3.7.1...v3.7.2
[3.7.1]: https://github.com/fmaass/teedy-docs/compare/v3.7.0...v3.7.1
[3.7.0]: https://github.com/fmaass/teedy-docs/compare/v3.6.7...v3.7.0
[3.6.7]: https://github.com/fmaass/teedy-docs/compare/v3.6.6...v3.6.7
[3.6.6]: https://github.com/fmaass/teedy-docs/compare/v3.6.5...v3.6.6
[3.6.5]: https://github.com/fmaass/teedy-docs/compare/v3.6.1...v3.6.5
[3.6.1]: https://github.com/fmaass/teedy-docs/compare/v3.6.0...v3.6.1
[3.6.0]: https://github.com/fmaass/teedy-docs/compare/v3.5.2...v3.6.0
[3.5.2]: https://github.com/fmaass/teedy-docs/compare/v3.5.0...v3.5.2
[3.5.0]: https://github.com/fmaass/teedy-docs/compare/v3.4.1...v3.5.0
[3.4.1]: https://github.com/fmaass/teedy-docs/releases/tag/v3.4.1
[3.4.0]: https://github.com/fmaass/teedy-docs/releases/tag/v3.4.0
[3.3.0]: https://github.com/fmaass/teedy-docs/releases/tag/v3.3.0
[3.2.2]: https://github.com/fmaass/teedy-docs/releases/tag/v3.2.2
[3.2.1]: https://github.com/fmaass/teedy-docs/releases/tag/v3.2.1
[3.1.0]: https://github.com/fmaass/teedy-docs/releases/tag/v3.1.0
[3.0.0]: https://github.com/fmaass/teedy-docs/releases/tag/v3.0.0
[2.9.0]: https://github.com/fmaass/teedy-docs/releases/tag/v2.9.0
