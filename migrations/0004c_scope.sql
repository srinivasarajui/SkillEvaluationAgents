-- 0004c: scope vocabulary details the foundation could not express (WP C, ARCHITECTURE §6).
--
-- implies_json: a term can imply several others (React implies JavaScript and JSX; TypeScript implies
--   JavaScript). parent_id/relation hold one parent only, so "implies" needs its own list of term ids.
-- detect: how the code named-entity check finds the term in question text.
--   'all'     = name and aliases are matched;
--   'aliases' = only aliases are matched (for names that are also plain English words, e.g. "Context", "Express");
--   'none'    = never matched in text (generic concepts such as "props"); it can still be named in scope chips.
--   An alias that starts with "pkg:" is a package / import name and is matched only in import statements.
ALTER TABLE scope_terms ADD COLUMN implies_json TEXT NOT NULL DEFAULT '[]';
ALTER TABLE scope_terms ADD COLUMN detect TEXT NOT NULL DEFAULT 'all' CHECK (detect IN ('all','aliases','none'));
