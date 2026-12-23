# Runbook: archiving a community meeting's notes

The Hive Commons community meets every other week at 10:00 AM ET (the community
calendar at hivecommons.dev/calendar carries the exact dates; hivecommons.dev/meet
links the single-event invite). The agenda and
notes are edited live in a shared Google Doc; that doc is the working surface between
meetings, not the record. After each meeting, the notes are archived on
[hivecommons.dev](https://hivecommons.dev/agenda/) as a dated page with a permanent
URL, versioned in this repository — the same treatment the org already gives
recordings (YouTube), governance (in-repo) and docs (docs.hivecommons.dev). This
runbook is the cadence: run it once per meeting, ideally within a day or two of the
call.

## What goes where

- `agenda/index.html` — the archive home. It links the live Google Doc (the editing
  surface for the next meeting) and lists every archived meeting, newest first.
- `agenda/<date>/index.html` — one page per meeting, in a directory named `YYYY-MM-DD` after the
  meeting date (for example `agenda/2026-12-03/`). Each page carries that
  meeting's attendees, agenda and notes, links the recording, and follows the same
  page contract as the rest of the site (CSP, canonical/Open Graph meta, the shared
  header/footer, no scripts).
- The Google Doc keeps everything else: the meeting-information header, the community
  links, the code of conduct, and the upcoming meeting's agenda. Only the per-meeting
  sections are archived.

## Steps

1. Export the doc as text: open the live agenda (linked from
   [hivecommons.dev/agenda](https://hivecommons.dev/agenda/)) and use
   *File → Download → Plain text (.txt)*, or fetch
   `https://docs.google.com/document/d/1eVJnPR4zua5ZhOqg-vVT-ndBpwXbPOdXar7AZqlqky0/export?format=txt`.
2. Copy the most recently archived page (e.g. `agenda/2026-12-03/index.html`) as
   `agenda/<date>/index.html` for the meeting you are archiving. Update:
   - the `<title>`, `description`, `canonical`, `og:url`, `og:title`,
     `twitter:title`, `og:description` and `twitter:description` to the new date;
   - the `<h1>` and the recording link in the hero (the `youtu.be` URL the doc's
     date heading carries);
   - the attendees list and the agenda-and-notes list — transcribe them faithfully
     from the export, HTML-escaping `&`, `<` and `>`;
   - the "Transcribed from … Google Doc on …" line to the archiving date.
   The next meeting's (still unheld) section at the top of the doc is not archived.
3. Add the new meeting to the archive list on `agenda/index.html`, newest first,
   with a one-line summary of what was covered.
4. Run the checks from the repository root (see
   [CONTRIBUTING.md](../CONTRIBUTING.md) and the README
   [Checks](../README.md#checks) section):

   ```sh
   node --test scripts/agenda-archive.test.mjs
   node --test scripts/*.test.mjs
   scripts/check-links.sh --external-warn
   scripts/check-redirects.sh
   ```

   `scripts/agenda-archive.test.mjs` fails if the new page is missing from the index
   or named outside the `YYYY-MM-DD` scheme; the page gates
   (`page-meta`, `page-csp`, `page-structure`, `page-markup`, `site-nav`, …) cover
   the new page like any other; `scripts/check-build-output.sh` (CI's `build` job)
   picks the page up from `agenda/` automatically, with no gate edit needed.

   The viewport gate is the exception: add the new page's path
   (`agenda/<date>/index.html`) to both `PAGES` and `SCHEME_MARKER.pages` in
   `scripts/viewport-layout_engines.mjs`. `scripts/viewport-layout.test.mjs` fails
   until every committed content page is listed in each.
5. Open a pull request against `main`, sign off the commit (`git commit -s`), and
   link the recording in the PR body so a reviewer can spot-check the transcript.

## Why a page per meeting

A dated page per meeting gives each call a citable permalink — the issue that asked
for this archive (#514) wanted the meeting record to be as referenceable as the
org's issues, PRs, talks and recordings, which a single mutable doc cannot be. Git
history provides the versioning: every archived page's edits are diffs, and the
archive can only be rearranged in the open.
