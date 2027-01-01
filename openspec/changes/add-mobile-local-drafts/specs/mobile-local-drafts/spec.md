## ADDED Requirements

### Requirement: Independent local drafts

Each client SHALL let the author start a blank draft or import a read-only copy without a prescribed file name or chapter structure.

#### Scenario: Import two files with the same name

- **WHEN** the author imports two supported files with the same name
- **THEN** the copies have different identities and editing one preserves the other copy and both originals

#### Scenario: Cancel selection

- **WHEN** the author dismisses the file picker without selecting a file
- **THEN** no draft is imported and the existing drafts are unchanged

### Requirement: Reliable saves and recovery

Each client SHALL distinguish unsaved text from confirmed writes and preserve a recoverable prior text across cursor-only saves.

#### Scenario: Edit the second occurrence

- **WHEN** an author edits the second of two identical sentences and reopens the saved draft
- **THEN** the first sentence remains unchanged and the second contains the saved edit

#### Scenario: Rejected write

- **WHEN** the underlying version changed or a write failed
- **THEN** the client keeps the pending text available and does not claim the write succeeded

#### Scenario: Cursor-only checkpoint

- **WHEN** two different texts have been saved in order and only the cursor is saved again
- **THEN** the first text remains available as the previous distinct text

### Requirement: Separate build and test evidence

Mobile verification SHALL distinguish executed tests from compiled test targets.

#### Scenario: Missing synthetic cases

- **WHEN** a required Android JVM test is absent or skipped
- **THEN** the Android verification fails before publishing any debug artifact

#### Scenario: iOS compile-only job

- **WHEN** the iOS build compiles the app and its test bundle without running tests
- **THEN** build output and storage checks are reported separately and the build makes no claim of XCTest execution
