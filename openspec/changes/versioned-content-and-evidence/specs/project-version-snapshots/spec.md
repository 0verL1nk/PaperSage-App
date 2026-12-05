## ADDED Requirements

### Requirement: Project source files have inspectable version history
The system SHALL keep every saved LaTeX file as an immutable revision and let an authenticated owner create named versions (a pointer set of file revisions), list them newest first, and delete version records without deleting any file or revision. Automatic protection versions SHALL be created at AI rewrite, restore, sync-import and import points; they SHALL carry a reason instead of a user name.

#### Scenario: User saves a named version
- **WHEN** the owner submits a non-empty name of at most 50 characters
- **THEN** a manual version SHALL be created from the current file revisions and appear at the top of the list
- **AND** a duplicate name in the same project SHALL be rejected with a stable reason code
- **AND** creating more than the configured manual limit SHALL be rejected with an actionable reason

#### Scenario: Automatic protection version
- **WHEN** an AI suggestion is applied, a restore starts, or a batch sync/import overwrites cloud files
- **THEN** an automatic version with the matching reason SHALL capture the pre-change state before the write
- **AND** consecutive AI rewrites within the reuse window SHALL reuse the previous protection version instead of adding another

#### Scenario: Deleting a version record
- **WHEN** the owner deletes a manual or automatic version record
- **THEN** only the version record and its pointers SHALL be removed
- **AND** files, revisions and their stored content SHALL remain readable from history

### Requirement: Content is deduplicated and retained with explicit limits
The system SHALL address stored file objects by content digest so identical content is stored once, SHALL keep the latest configured revisions plus a time window plus every revision referenced by a version, and SHALL never delete the current revision. Unreferenced objects SHALL be reclaimed only after a minimum age and a repeated reference check.

#### Scenario: Saving unchanged content
- **WHEN** the submitted content equals the current revision content
- **THEN** no new revision and no additional stored object SHALL be created

#### Scenario: Cleanup keeps referenced revisions
- **WHEN** retention removes old unreferenced revisions
- **THEN** any revision referenced by a version SHALL be kept
- **AND** content objects SHALL be queued for delayed removal only when no revision references them

### Requirement: Owners compare files between versions and current content
The system SHALL return a file-level comparison aligned by file identity for a version against current content or another version, marking each file added, modified, removed or unchanged, and SHALL return both text sides for line-level rendering with explicit binary and size limits. Cross-project or non-owner access SHALL behave as not found.

#### Scenario: Compare a version with current content
- **WHEN** the owner opens a version in the history panel
- **THEN** changed files SHALL be listed with status and size, and a text file SHALL render a side-by-side line diff
- **AND** renamed files SHALL be compared as the same file rather than as add plus remove
- **AND** binary or oversized files SHALL state the limitation and offer download instead of a text diff

### Requirement: Owners restore a file or a whole project safely
The system SHALL restore one file or all files to a version by creating new revisions and advancing pointers, SHALL create a protection version of the current state in the same transaction, SHALL verify required content is readable before changing anything, and SHALL report an idempotent result when the current state already equals the version. Ownership SHALL be checked for the project and both version identifiers.

#### Scenario: Restore one file
- **WHEN** the owner confirms a single-file restore
- **THEN** that file SHALL receive a restore revision with its content and path from the version
- **AND** other files SHALL remain unchanged
- **AND** a conflict at the target path SHALL be rejected with guidance to restore the whole project

#### Scenario: Restore the whole project
- **WHEN** the owner confirms a whole-project restore
- **THEN** content, paths and existence SHALL match the version
- **AND** files added after the version SHALL be removed from the active project and files deleted after it SHALL be revived
- **AND** the confirmation SHALL state how many files will be rewritten, deleted and revived

#### Scenario: Restore is repeated
- **WHEN** the current state already equals the target version
- **THEN** the response SHALL report that no restore was needed
- **AND** no new revision or protection version SHALL be created

#### Scenario: Required content is missing
- **WHEN** any required content object cannot be read
- **THEN** the restore SHALL fail with an explicit reason and SHALL make no change

#### Scenario: A protection version exists
- **WHEN** a restore has completed
- **THEN** the pre-restore state SHALL be available as a protection version and SHALL itself be restorable

### Requirement: Concurrent saving does not silently overwrite newer content
The system SHALL accept an optional expected revision on save; a mismatch SHALL return a conflict without writing, and the client SHALL keep the local input and ask the user to reload instead of overwriting silently. A temporary deployment switch MAY require the revision, and SHALL be removed after old clients are confirmed gone.

#### Scenario: Stale editor saves
- **WHEN** a save carries an expected revision that is older than the current revision
- **THEN** the server SHALL reject it with a conflict reason and SHALL not change content
- **AND** the editor SHALL preserve the unsaved input and show a clear message

#### Scenario: Revision is not carried
- **WHEN** the save omits the expected revision and the deployment switch is off
- **THEN** the save SHALL be accepted as before, and the event SHALL be recorded for migration tracking

### Requirement: Version history is unavailable to guests and non-owners
The system SHALL require an authenticated project owner for every version, comparison and restore request, SHALL not send version requests from guest workspaces, and SHALL hide the entry point from guests.

#### Scenario: Another user requests version data
- **WHEN** a different authenticated user lists, creates, deletes, compares or restores a version
- **THEN** the response SHALL be not found without disclosing names, paths or content

#### Scenario: Guest opens the writing page
- **WHEN** a guest uses the local workspace
- **THEN** the version entry point SHALL NOT render and no version request SHALL be sent
