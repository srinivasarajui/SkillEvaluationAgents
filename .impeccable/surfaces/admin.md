---
version: 1
slug: "admin"
primary_target: "admin"
related_targets: []
---

# Surface: staff console (/admin/*), dashboard first

Mode: Operate. Laptop/desktop. Audience: Vasista staff (admins and custom roles) who review results, build tests and question banks, invite people and manage users and roles. Home is an activity dashboard. Anti-goals: grey KPI-tile SaaS template; surveillance tone about candidates. Build path: code-led (no image generation). Layout, navigation and controls stay standard shadcn/Radix; the world lends type, palette, density and the signature move only.

Kept disciplines (from the round's declined catalog designs): live session rows update in place and columns never move; one fixed hue per topic everywhere (charts, tags, reports); answered, skipped and follow-up states are stamped, never hidden; score dots on one fixed size scale; each topic always shows level, ± error and last tested.

## Direction contract

THESIS: Every session is a small muggu, the shape of someone's test visible at a glance, so staff read patterns rather than rows of grey numbers. Refuses the KPI-tile dashboard.

OWN-WORLD: Deep-indigo left rail and lime-washed off-white ground; rice-flour white strokes on indigo; turmeric for the primary action and selection; a fixed per-topic hue family (turmeric, leaf, peacock, laterite, indigo-light); muted kumkum red only for failures and integrity flags. Workhorse UI sans, Noto Sans Telugu for the product name, tabular figures, medium-dense tables.

STORY: Staff see this week's activity, what needs their review, and act: review a session, invite someone, build or publish a test.

FIRST VIEWPORT: Indigo rail (Dashboard, Tests, Question bank, Topics, Sessions, Users & roles) with "Ardhamaindha? by Vasista" at its top. Header: search and user menu. Top row: tests taken this week with an 8-week sparkline (onset marked), in progress, average score by topic, needs-review count. Below: a "Needs review" table (low AI confidence, integrity events) and a "Live sessions" table, each row carrying its muggu thumbnail.

FORM: Muggulu dot grid; position 1 on the grounded list (Impeccable's pick, chosen by the owner over the roll's assignment); seed:6e5aa22b06f8fe66. Signature interaction: hovering or focusing a session's muggu thumbnail reveals each dot's topic, difficulty and score.

FINISH: unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance
