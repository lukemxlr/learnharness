# Third-Party Notices & Pattern Attributions

LearnHarness (`AGPL-3.0-only`) builds upon its own upstream architecture (`amosblomqvist/learnharness`, `AGPL-3.0-only`) and incorporates architectural patterns and UI concepts inspired by the following community LearnHarness projects inspected during planning. All code in the exam-preparation platform (`M1–M5`) was written natively for LearnHarness's 4-zone hexagonal architecture, and compatible licensing obligations are preserved under `AGPL-3.0-only`.

## Referenced Community Projects

1. **kerr-mwv/learning-path-plugin**
   - License: `AGPL-3.0-only`
   - Influence: Structured syllabus scope contract, guided architect workflow concepts, roadmap node prerequisites and inspector tabs (`Node / Architect`), and optional/integrative checkpoint semantics.

2. **Doshhhh/roadmap-learnharness** & **808arc/roadmap-learnharness**
   - License: `AGPL-3.0-only`
   - Influence: Visual DAG roadmap presentation concepts (vertical/horizontal orientation toggle, visual node inspector panel, session launch affordances). Implemented natively with `@xyflow/react` and a deterministic topological layered DAG layout backed by M1 Learner Memory instead of Knowledge-Graph-only mastery.

3. **Huskhd/learnharness-activity-heatmap**
   - License: `MIT`
   - Influence: 15-minute idle-gap session segmentation concept and 7-weekday calendar activity heatmap visual grammar. Implemented natively with an incremental `activity-index.json` store and two-track Effort vs. Verified Mastery separation.
