# Published Compositions (`published/`)

This directory is the canonical repository section for original songs and symphonic works written in **Tenuto Studio 5**.

Every published piece is tracked in [`manifest.json`](./manifest.json) with an explicit **semantic version number (`MAJOR.MINOR.PATCH`)** that increments automatically whenever the song is updated, alongside immutable revision snapshots in `published/revisions/<song-id>/v<version>.txt` so any two versions—or live Studio edits—can be diffed cleanly.

---

## Published Catalog

| Title | ID | Current Version | File | Structure |
| --- | --- | --- | --- | --- |
| **Symphony No. 1 in D Minor** | `symphony-no-1-in-d-minor` | `v2.0.0` | [`symphony-no-1-in-d-minor.txt`](./symphony-no-1-in-d-minor.txt) | 4 Movements • 816 Measures • Full Orchestra |

---

## Directory Layout

```text
published/
├── manifest.json                                         # Versioned catalog & revision history
├── README.md                                             # Publishing, versioning & diff guide
├── symphony-no-1-in-d-minor.txt                          # Latest canonical score (.txt)
└── revisions/
    └── symphony-no-1-in-d-minor/
        ├── v1.0.0.txt                                    # Initial macro-based score snapshot
        └── v2.0.0.txt                                    # Complete 816-measure through-composed v2 snapshot
```

---

## Updating a Published Song & Bumping Its Version

Whenever you edit a `.txt` score in `published/` (or save a new song), run the song version manager so its version number is bumped (`patch`, `minor`, or `major`) and a snapshot is archived for future diffs:

```bash
# Bump patch version (e.g. 2.0.0 -> 2.0.1) after editing published/symphony-no-1-in-d-minor.txt
npm run songs:update -- symphony-no-1-in-d-minor patch "Refine brass voicings in Finale coda"

# Bump minor version (e.g. 2.0.1 -> 2.1.0) for new sections or re-orchestrations
npm run songs:update -- symphony-no-1-in-d-minor minor "Expand Scherzo Trio woodwind counterpoint"

# Publish a brand-new .txt file placed in published/<slug>.txt (starts at v1.0.0)
npm run songs:publish -- <slug> "Song Title" "Initial publication"
```

> **Automatic Version Enforcement:** If a published `.txt` file differs from its latest recorded revision snapshot, `npm run songs:update` increments the song's `version` in `published/manifest.json`, writes `published/revisions/<id>/v<newVersion>.txt`, and updates `updatedAt`.

---

## Diffing Versions

You can diff published songs either from the terminal or directly inside the **Tenuto Studio 5** web/desktop interface (**`📜 Published`** button in the top Transport bar):

```bash
# Diff uncommitted edits in published/<id>.txt against its latest archived revision
npm run songs:diff -- symphony-no-1-in-d-minor

# Diff any two specific versions (e.g. v1.0.0 vs v2.0.0)
npm run songs:diff -- symphony-no-1-in-d-minor 1.0.0 2.0.0
```

Inside **Tenuto Studio 5**:
1. Click **`📜 Published`** in the top Transport bar to browse all published songs and their `vX.Y.Z` badges.
2. Click **`Load in Studio`** to open any published score (or any historical revision) in the editor.
3. Edit notes, dynamics, or measures in the Studio, then open **`📜 Published` → `Diff Live Editor vs Published`** to inspect a measure-annotated unified diff (`+` / `-` lines and changed measure numbers) and export or stage the next bumped version (`v2.0.1` / `v2.1.0` / `v3.0.0`).
