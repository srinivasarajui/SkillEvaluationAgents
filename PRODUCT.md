# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

- **Primary: people taking a test.** Job candidates (hiring) and Vasista employees (internal skill checks). External candidates open a private invitation link; employees have accounts by default, and take one timed, adaptive technical assessment. Their experience is the priority. Tests are taken laptop-first; phones must work for non-coding tests.
- **Secondary: staff (evaluators and admins).** They sign in to the admin console, which opens on an activity dashboard (tests taken, scores by topic, pass rates). Hiring managers and tech leads who define topics and sub-topics, build the question bank, create and publish tests, invite people, and read scores and reports (admin console).

## Product Purpose

Run fair, adaptive technical evaluations conducted by AI agents. Each person gets a 0–10 score per topic and overall, with a ± error and a level band, plus a detailed assessment report that explains what was tested and why the score is what it is. Success means the score reflects real understanding, including design and best-practice reasoning ("why"), not just recall.

## Positioning

An adaptive test (difficulty follows a per-topic ability estimate) that probes understanding the way an interviewer would: it asks follow-up "why" questions after open answers and grades written and coding answers against a rubric.

## Operating Context

- Test takers arrive from an emailed link, read an intro, start a fixed-length timed session, answer one question at a time, and may see their report afterwards, depending on the test's settings.
- Question types: single- and multi-answer multiple choice, written answers, coding, matching, ordering, and interview-style follow-ups.
- Time is enforced on the server; the session ends when time runs out or the person finishes early.
- Evaluators work in the admin console: topics, question bank (manual and AI-drafted questions), tests, invitations, session detail, and score overrides.

## Capabilities and Constraints

- Runs on Cloudflare (Workers, D1, Workflows, Workers AI, AI Gateway). The frontend is plain HTML/CSS/JS in `public/` (`take.html` for test takers, `admin.html` for evaluators); there is no framework.
- Answer keys never reach the test taker's browser.
- Report visibility is set per test: evaluator only, a summary for the test taker, or the full report.
- Open decisions: whether scores are shown immediately, a minimum number of questions per topic, and data retention (see `docs/REQUIREMENTS.md` §11).

## Brand Commitments

- Company: **Vasista**. Product name: **Ardhamaindha?** (Telugu అర్థమైందా?, "Got it? Understood?"), the classic Telugu-movie classroom line. Written as "Ardhamaindha? by Vasista"; the question mark is part of the name.
- The name is deliberately playful and rooted in Telugu film pop culture; the experience stays serious about fairness and never mocks the test taker.
- Logo, colors and tone of voice have not been provided yet; do not invent them. Trademark clearance for the name is still open.

## Evidence on Hand

- Requirements: `docs/REQUIREMENTS.md`.
- No testimonials, customer names, benchmarks or validity studies exist; do not fabricate any.

## Experience anti-goals

- Exam-hall stress: loud timers, red warnings, surveillance vibes.
- A generic SaaS template look with nothing that says Ardhamaindha? or Vasista.

## Product Principles

1. The test taker's focus comes first: one question at a time, clear time remaining, nothing that distracts or adds stress.
2. Fairness is visible: what was tested and how the score was reached are explained in plain words.
3. Understanding over recall: the product rewards explaining why, not only picking the right option.
4. Nothing hides the evaluator's judgment: AI grades can be reviewed and overridden by a person.

## Accessibility & Inclusion

WCAG 2.2 AA is required, for the test page in particular: full keyboard operation (including matching and ordering questions), screen reader support, sufficient contrast, and a timer that is announced without being disruptive.
