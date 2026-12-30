# Change Log

## 1.3.1

Security hardening release.

- Fixed a case where a specially crafted `.dbml` **file name** could run script inside the
  preview webview. File names are now treated strictly as data.
- Exported SVGs and the preview now escape table, column, and group names, so diagram content
  can no longer inject markup.
- Previewing or hovering a file with very long runs of whitespace no longer freezes the editor
  (the parser and hover patterns are now linear-time).
- Saving or loading the diagram layout no longer follows a symbolic link at the
  `.erd-layout.json` path, preventing an unrelated file from being overwritten.
- The published package no longer includes development-only files.
