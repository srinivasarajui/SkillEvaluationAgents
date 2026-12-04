/**
 * Seed vocabulary for the scope model (FR-42, ARCHITECTURE §6.1).
 *
 * Each term has a kind, a name, aliases, known versions and at most one parent with a relation:
 *  - builtin:   a core feature of the parent (useState is a built-in of React). Allowed when the parent is.
 *  - ecosystem: a separate library around the parent (Zustand around React). Never allowed unless named.
 * `implies` lists other terms a technology brings with it (React implies JavaScript and JSX).
 *
 * Aliases are matched in question text on word boundaries. An alias starting with "pkg:" is a package or
 * import name, matched only in import / require / from statements ("pkg:java.*" matches a prefix).
 * `detect` controls text matching: "all" (name + aliases), "aliases" (the name is also an everyday word,
 * e.g. Express, Context), "none" (generic concepts that are never matched in text).
 *
 * Ids are stable ("v_<slug>") so the seed can be re-applied with INSERT OR IGNORE.
 */

export type TermKind = "technology" | "framework" | "library" | "concept";
export type TermRelation = "builtin" | "implies" | "ecosystem";
export type TermDetect = "all" | "aliases" | "none";

export interface SeedTerm {
  id: string;
  kind: TermKind;
  name: string;
  aliases: string[];
  versions: string[];
  parent: string | null;
  relation: TermRelation | null;
  implies: string[];
  detect: TermDetect;
  description: string;
}

type Opts = Partial<Omit<SeedTerm, "id" | "kind" | "name">>;

const slug = (name: string) =>
  "v_" + name.toLowerCase().replace(/\+\+/g, "pp").replace(/#/g, "sharp").replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "");

const SEED: SeedTerm[] = [];

function add(kind: TermKind, name: string, opts: Opts = {}): string {
  const id = slug(name);
  SEED.push({
    id, kind, name,
    aliases: opts.aliases ?? [],
    versions: opts.versions ?? [],
    parent: opts.parent ?? null,
    relation: opts.relation ?? null,
    implies: opts.implies ?? [],
    detect: opts.detect ?? "all",
    description: opts.description ?? "",
  });
  return id;
}

/** Built-in features of `parent`: [name, aliases?, detect?]. Kind is concept. */
function builtins(parent: string, list: [string, string[]?, TermDetect?][]) {
  for (const [name, aliases, detect] of list) add("concept", name, { parent, relation: "builtin", aliases, detect });
}

/** Ecosystem libraries/frameworks around `parent`: [kind, name, aliases?, detect?]. */
function ecosystem(parent: string, list: [TermKind, string, string[]?, TermDetect?][]) {
  for (const [kind, name, aliases, detect] of list) add(kind, name, { parent, relation: "ecosystem", aliases, detect });
}

// ---- JavaScript, TypeScript, web platform --------------------------------------------------------
const JS = add("technology", "JavaScript", {
  aliases: ["JS", "ECMAScript", "ES6", "ES2015", "vanilla JS"],
  versions: ["ES2015", "ES2020", "ES2022", "ES2024"],
  description: "The language, its standard library and runtime semantics.",
});
builtins(JS, [
  ["Promise", ["Promises", "Promise.all", "Promise.race", "Promise.allSettled"]],
  ["async/await", ["async function", "async functions"]],
  ["closures", [], "none"],
  ["event loop", [], "none"],
  ["array methods", [], "none"],
  ["ES modules", ["ESM", "ECMAScript modules"]],
  ["fetch API", ["fetch()"]],
  ["prototypes", [], "none"],
  ["Map and Set", ["WeakMap", "WeakSet"]],
  ["destructuring", [], "none"],
  ["generators", [], "none"],
]);
const HTML = add("technology", "HTML", { aliases: ["HTML5"], description: "Markup, semantic elements and forms." });
builtins(HTML, [["semantic elements", [], "none"], ["ARIA", ["WAI-ARIA", "aria-label", "aria-live"]], ["HTML forms", [], "none"]]);
const DOM = add("technology", "DOM", {
  aliases: ["Document Object Model", "document.querySelector", "addEventListener", "Web APIs"],
  implies: [JS, HTML],
  description: "The browser document model and Web APIs.",
});
builtins(DOM, [["localStorage", ["sessionStorage"]], ["DOM events", ["event bubbling", "event delegation"], "aliases"]]);
const TS = add("technology", "TypeScript", {
  aliases: ["TS", "tsconfig.json", "pkg:typescript"],
  versions: ["4.9", "5.0", "5.4", "5.6"],
  implies: [JS],
  description: "Static types for JavaScript.",
});
builtins(TS, [
  ["generics", [], "none"],
  ["interfaces", [], "none"],
  ["type guards", [], "none"],
  ["utility types", [], "none"],
  ["union types", [], "none"],
]);
ecosystem(JS, [
  ["framework", "Vue", ["Vue.js", "VueJS", "pkg:vue"]],
  ["framework", "Angular", ["AngularJS", "pkg:@angular/core", "pkg:@angular/common"]],
  ["framework", "Svelte", ["SvelteKit", "pkg:svelte"]],
  ["library", "jQuery", ["pkg:jquery"]],
  ["library", "Lodash", ["pkg:lodash", "pkg:lodash-es"]],
  ["library", "Axios", ["axios", "pkg:axios"]],
  ["library", "Jest", ["pkg:jest", "pkg:@jest/globals"]],
  ["library", "Vitest", ["pkg:vitest"]],
  ["library", "Mocha", ["pkg:mocha"]],
  ["library", "Webpack", ["webpack", "pkg:webpack"]],
  ["library", "Vite", ["pkg:vite"]],
  ["library", "Babel", ["pkg:@babel/core"]],
  ["library", "ESLint", ["pkg:eslint"]],
  ["library", "Prettier", ["pkg:prettier"]],
  ["library", "RxJS", ["pkg:rxjs"]],
  ["technology", "GraphQL", ["pkg:graphql"]],
]);

// ---- React ----------------------------------------------------------------------------------------
const REACT = add("framework", "React", {
  aliases: ["React.js", "ReactJS", "pkg:react", "pkg:react-dom", "pkg:react-dom/client"],
  versions: ["16", "17", "18", "19"],
  implies: [JS, DOM, HTML],
  description: "The React library: components, JSX, hooks, state and rendering.",
});
builtins(REACT, [
  ["JSX", ["TSX"]],
  ["useState", []],
  ["useReducer", []],
  ["useContext", []],
  ["Context", ["React Context", "Context API", "createContext", "Context.Provider", "context provider"], "aliases"],
  ["lifting state up", ["lift state up", "lifting state", "lift the state up"]],
  ["props", [], "none"],
  ["component state", [], "none"],
  ["controlled components", ["controlled component", "uncontrolled component", "uncontrolled components"]],
  ["class components", ["class component", "React.Component", "this.setState", "componentDidMount", "componentDidUpdate", "componentWillUnmount"]],
  ["function components", [], "none"],
  ["hooks", ["React hooks", "custom hook", "custom hooks", "rules of hooks"], "aliases"],
  ["useEffect", []],
  ["useLayoutEffect", []],
  ["useMemo", []],
  ["useCallback", []],
  ["useRef", []],
  ["useId", []],
  ["useTransition", ["startTransition"]],
  ["useDeferredValue", []],
  ["useSyncExternalStore", []],
  ["useOptimistic", []],
  ["useActionState", []],
  ["React.memo", ["memo()"]],
  ["Suspense", ["React.lazy"]],
  ["Fragment", ["React.Fragment"], "aliases"],
  ["forwardRef", []],
  ["portals", ["createPortal"], "aliases"],
  ["StrictMode", ["React.StrictMode"]],
  ["error boundaries", ["error boundary", "componentDidCatch", "getDerivedStateFromError"]],
  ["reconciliation", ["virtual DOM"], "aliases"],
  ["Server Components", ["React Server Components", "use client", "use server"], "aliases"],
]);
ecosystem(REACT, [
  ["library", "Redux", ["pkg:redux"]],
  ["library", "Redux Toolkit", ["RTK Query", "createSlice", "configureStore", "pkg:@reduxjs/toolkit"]],
  ["library", "React Redux", ["react-redux", "useSelector", "useDispatch", "pkg:react-redux"]],
  ["library", "Zustand", ["zustand", "pkg:zustand"]],
  ["library", "MobX", ["mobx", "pkg:mobx", "pkg:mobx-react", "pkg:mobx-react-lite"]],
  ["library", "Jotai", ["jotai", "pkg:jotai"]],
  ["library", "Recoil", ["RecoilRoot", "useRecoilState", "useRecoilValue", "pkg:recoil"]],
  ["library", "XState", ["xstate", "pkg:xstate", "pkg:@xstate/react"]],
  ["library", "Valtio", ["valtio", "pkg:valtio"]],
  ["library", "TanStack Query", ["React Query", "react-query", "useQuery", "useMutation", "useInfiniteQuery", "pkg:@tanstack/react-query", "pkg:react-query"]],
  ["library", "SWR", ["useSWR", "pkg:swr"]],
  ["library", "React Router", ["react-router", "react-router-dom", "useNavigate", "useParams", "pkg:react-router", "pkg:react-router-dom"]],
  ["library", "TanStack Router", ["pkg:@tanstack/react-router"]],
  ["framework", "Next.js", ["NextJS", "getServerSideProps", "getStaticProps", "pkg:next"]],
  ["framework", "Remix", ["pkg:@remix-run/react"]],
  ["framework", "Gatsby", ["pkg:gatsby"]],
  ["framework", "React Native", ["pkg:react-native"]],
  ["library", "React Hook Form", ["react-hook-form", "pkg:react-hook-form"]],
  ["library", "Formik", ["pkg:formik"]],
  ["library", "styled-components", ["pkg:styled-components"]],
  ["library", "Material UI", ["MUI", "pkg:@mui/material"]],
  ["library", "React Testing Library", ["@testing-library/react", "pkg:@testing-library/react"]],
  ["library", "Immer", ["pkg:immer", "pkg:use-immer"]],
  ["library", "Apollo Client", ["pkg:@apollo/client"]],
]);

// ---- Node.js --------------------------------------------------------------------------------------
const NODE_MODULES = ["fs", "fs/promises", "path", "os", "http", "https", "http2", "crypto", "events", "stream", "util", "url",
  "child_process", "cluster", "worker_threads", "buffer", "assert", "zlib", "net", "dns", "readline", "querystring", "timers",
  "perf_hooks", "async_hooks", "process", "v8", "vm", "tls", "dgram", "module", "test"];
const NODE = add("technology", "Node.js", {
  aliases: ["NodeJS", "pkg:node:*", ...NODE_MODULES.map((m) => `pkg:${m}`)],
  versions: ["18", "20", "22"],
  implies: [JS],
  description: "The Node.js runtime and its built-in modules.",
});
builtins(NODE, [
  ["EventEmitter", []],
  ["Node streams", [], "none"],
  ["Buffer", []],
  ["process.nextTick", ["setImmediate"]],
  ["worker_threads", []],
  ["child_process", []],
  ["npm", ["package.json", "npm install"], "none"],
  ["CommonJS", ["module.exports"]],
]);
ecosystem(NODE, [
  ["framework", "Express", ["Express.js", "ExpressJS", "pkg:express"], "aliases"],
  ["framework", "Fastify", ["pkg:fastify"]],
  ["framework", "NestJS", ["Nest.js", "pkg:@nestjs/core", "pkg:@nestjs/common"]],
  ["framework", "Koa", ["pkg:koa"]],
  ["framework", "Hono", ["pkg:hono"]],
  ["library", "Prisma", ["pkg:@prisma/client", "pkg:prisma"]],
  ["library", "Sequelize", ["pkg:sequelize"]],
  ["library", "TypeORM", ["pkg:typeorm"]],
  ["library", "Mongoose", ["pkg:mongoose"]],
  ["library", "Socket.IO", ["socket.io", "pkg:socket.io"]],
  ["library", "Knex", ["knex", "pkg:knex"]],
]);

// ---- Python ---------------------------------------------------------------------------------------
const PY_STDLIB = ["collections", "itertools", "functools", "os", "sys", "re", "json", "math", "datetime", "unittest", "abc", "enum",
  "pathlib", "logging", "random", "time", "threading", "multiprocessing", "subprocess", "heapq", "bisect", "copy", "contextlib",
  "operator", "string", "io", "csv", "statistics", "decimal", "fractions", "uuid", "hashlib", "queue", "socket", "struct", "textwrap",
  "pprint", "inspect", "traceback", "weakref", "argparse", "sqlite3", "concurrent", "asyncio", "typing", "dataclasses", "secrets",
  "shutil", "tempfile", "glob", "pickle", "array", "types", "warnings", "timeit", "doctest", "__future__"];
const PY = add("technology", "Python", {
  aliases: ["Python 3", "CPython", ...PY_STDLIB.map((m) => `pkg:${m}`)],
  versions: ["3.9", "3.10", "3.11", "3.12", "3.13"],
  description: "The Python language and its standard library.",
});
builtins(PY, [
  ["list comprehensions", ["list comprehension", "dict comprehension", "set comprehension"]],
  ["Python generators", [], "none"],
  ["decorators", [], "none"],
  ["context managers", ["context manager", "with statement", "__enter__", "__exit__"]],
  ["asyncio", []],
  ["dataclasses", ["dataclass", "@dataclass"]],
  ["type hints", ["type hint", "type annotations"]],
  ["GIL", ["Global Interpreter Lock"]],
  ["pip", ["pip install"], "none"],
]);
ecosystem(PY, [
  ["framework", "Django", ["pkg:django"]],
  ["framework", "Flask", ["pkg:flask"]],
  ["framework", "FastAPI", ["pkg:fastapi"]],
  ["library", "pandas", ["Pandas", "pkg:pandas"]],
  ["library", "NumPy", ["numpy", "pkg:numpy"]],
  ["library", "pytest", ["pkg:pytest"]],
  ["library", "SQLAlchemy", ["pkg:sqlalchemy"]],
  ["library", "Pydantic", ["pydantic", "pkg:pydantic"]],
  ["library", "Requests", ["requests.get", "requests.post", "Requests library", "pkg:requests"], "aliases"],
  ["library", "Celery", ["pkg:celery"]],
  ["library", "scikit-learn", ["sklearn", "pkg:sklearn"]],
  ["library", "TensorFlow", ["pkg:tensorflow"]],
  ["library", "PyTorch", ["torch", "pkg:torch"]],
  ["library", "Matplotlib", ["matplotlib", "pkg:matplotlib"]],
]);

// ---- Java and Spring ------------------------------------------------------------------------------
const JAVA = add("technology", "Java", {
  aliases: ["JDK", "JVM", "pkg:java.*", "pkg:javax.*"],
  versions: ["8", "11", "17", "21"],
  description: "The Java language, JVM and standard library.",
});
builtins(JAVA, [
  ["Streams API", ["Stream API", "java.util.stream", "Collectors.toList"]],
  ["Collections framework", ["ArrayList", "HashMap", "LinkedList", "HashSet", "TreeMap"]],
  ["Java generics", [], "none"],
  ["Optional", ["Optional.of", "Optional.empty", "Optional.ofNullable"], "aliases"],
  ["lambdas", [], "none"],
  ["records", [], "none"],
  ["CompletableFuture", []],
  ["ExecutorService", ["java.util.concurrent"]],
  ["garbage collection", [], "none"],
]);
const SPRING = add("framework", "Spring", {
  parent: JAVA,
  relation: "ecosystem",
  aliases: ["Spring Framework", "Spring IoC", "ApplicationContext", "pkg:org.springframework.*"],
  detect: "aliases",
  description: "The Spring Framework core: IoC container, beans, MVC.",
});
builtins(SPRING, [
  ["dependency injection", [], "none"],
  ["Spring beans", ["@Autowired", "@Component", "@Service", "@Bean", "@Configuration", "@Repository"]],
  ["Spring MVC", ["Spring Web", "@RestController", "@GetMapping", "@PostMapping", "@RequestMapping", "DispatcherServlet"]],
]);
ecosystem(SPRING, [
  ["framework", "Spring Boot", ["@SpringBootApplication", "SpringApplication", "pkg:org.springframework.boot.*"]],
  ["library", "Spring Data JPA", ["Spring Data", "JpaRepository", "CrudRepository", "pkg:org.springframework.data.*"]],
  ["library", "Spring Security", ["SecurityFilterChain", "pkg:org.springframework.security.*"]],
]);
ecosystem(JAVA, [
  ["library", "Hibernate", ["pkg:org.hibernate.*"]],
  ["library", "JPA", ["Jakarta Persistence", "EntityManager", "@Entity", "pkg:jakarta.persistence.*", "pkg:javax.persistence.*"]],
  ["library", "JUnit", ["pkg:org.junit.*"]],
  ["library", "Mockito", ["pkg:org.mockito.*"]],
  ["library", "Lombok", ["pkg:lombok.*"]],
  ["technology", "Maven", ["pom.xml"]],
  ["technology", "Gradle", ["build.gradle"]],
]);

// ---- SQL and databases ----------------------------------------------------------------------------
const SQL = add("technology", "SQL", { description: "Standard SQL: queries, joins, indexes, transactions." });
builtins(SQL, [
  ["joins", [], "none"],
  ["indexes", [], "none"],
  ["transactions", [], "none"],
  ["window functions", ["window function", "PARTITION BY"]],
  ["common table expressions", ["common table expression", "CTE", "WITH RECURSIVE"]],
  ["normalization", [], "none"],
]);
const PG = add("technology", "PostgreSQL", {
  aliases: ["Postgres", "psql", "pkg:pg", "pkg:psycopg2", "pkg:psycopg", "pkg:asyncpg"],
  versions: ["13", "14", "15", "16", "17"],
  implies: [SQL],
  description: "PostgreSQL and its SQL dialect.",
});
builtins(PG, [["JSONB", ["jsonb"]], ["GIN index", ["GIN indexes"]], ["VACUUM", ["autovacuum"]], ["MVCC", []]]);
add("technology", "MySQL", { aliases: ["pkg:mysql", "pkg:mysql2", "InnoDB"], implies: [SQL] });
add("technology", "SQLite", { aliases: ["pkg:better-sqlite3"], implies: [SQL] });
add("technology", "SQL Server", { aliases: ["MSSQL", "T-SQL"], implies: [SQL] });
add("technology", "Oracle Database", { aliases: ["PL/SQL", "Oracle DB"], implies: [SQL] });
add("technology", "MongoDB", { aliases: ["pkg:mongodb"] });
add("technology", "Redis", { aliases: ["pkg:redis", "pkg:ioredis"] });

// ---- CSS ------------------------------------------------------------------------------------------
const CSS = add("technology", "CSS", { aliases: ["CSS3", "Cascading Style Sheets"], description: "Styling: selectors, layout, cascade." });
builtins(CSS, [
  ["Flexbox", ["flexbox", "display: flex"]],
  ["CSS Grid", ["display: grid", "grid-template-columns"]],
  ["media queries", ["media query", "@media"]],
  ["custom properties", ["CSS variables", "custom property"]],
  ["specificity", [], "none"],
  ["box model", [], "none"],
  ["CSS animations", ["@keyframes"]],
  ["container queries", ["@container"]],
]);
ecosystem(CSS, [
  ["framework", "Tailwind CSS", ["Tailwind", "pkg:tailwindcss"]],
  ["library", "Sass", ["SCSS", "pkg:sass"]],
  ["library", "Less", ["Less CSS", "pkg:less"], "aliases"],
  ["framework", "Bootstrap", ["pkg:bootstrap"]],
  ["library", "PostCSS", ["pkg:postcss"]],
  ["library", "CSS Modules", [".module.css"]],
]);

// ---- Git ------------------------------------------------------------------------------------------
const GIT = add("technology", "Git", { aliases: ["git"], description: "Version control with Git." });
builtins(GIT, [
  ["git rebase", ["rebase", "interactive rebase"]],
  ["git merge", ["merge commit", "fast-forward merge"]],
  ["branching", [], "none"],
  ["cherry-pick", ["git cherry-pick"]],
  ["git stash", []],
  ["git bisect", []],
  ["reflog", ["git reflog"]],
  ["git hooks", ["pre-commit hook"]],
  ["submodules", ["git submodule", "submodule"]],
]);
ecosystem(GIT, [
  ["technology", "GitHub", []],
  ["technology", "GitHub Actions", []],
  ["technology", "GitLab", []],
  ["technology", "Bitbucket", []],
  ["technology", "Git LFS", []],
]);

// ---- Docker and containers ------------------------------------------------------------------------
const DOCKER = add("technology", "Docker", { aliases: ["docker"], description: "Containers, images and Dockerfiles." });
builtins(DOCKER, [
  ["Dockerfile", []],
  ["Docker Compose", ["docker-compose", "docker compose", "docker-compose.yml", "compose.yaml"]],
  ["multi-stage builds", ["multi-stage build"]],
  ["container images", [], "none"],
  ["volumes", [], "none"],
]);
const K8S = add("technology", "Kubernetes", { aliases: ["K8s", "kubectl"], description: "Container orchestration." });
ecosystem(K8S, [["technology", "Helm", ["Helm chart", "Helm charts"]]]);
ecosystem(DOCKER, [["technology", "Podman", []], ["technology", "Docker Swarm", []]]);

// ---- Cloud basics ---------------------------------------------------------------------------------
add("concept", "cloud computing", { detect: "none", aliases: ["IaaS", "PaaS", "SaaS", "serverless"] });
const AWS = add("technology", "AWS", { aliases: ["Amazon Web Services", "pkg:aws-sdk", "pkg:@aws-sdk/*", "pkg:boto3"] });
builtins(AWS, [
  ["Amazon S3", ["S3 bucket", "S3"]],
  ["EC2", ["Amazon EC2"]],
  ["AWS Lambda", []],
  ["DynamoDB", []],
  ["IAM", ["IAM role", "IAM policy"]],
  ["CloudFront", []],
  ["RDS", ["Amazon RDS"]],
  ["SQS", ["Amazon SQS"]],
  ["SNS", ["Amazon SNS"]],
  ["CloudFormation", []],
]);
const AZURE = add("technology", "Azure", { aliases: ["Microsoft Azure", "pkg:@azure/*"] });
builtins(AZURE, [["Azure Functions", []], ["Azure Blob Storage", []], ["Microsoft Entra ID", ["Azure AD", "Azure Active Directory"]], ["AKS", ["Azure Kubernetes Service"]]]);
const GCP = add("technology", "Google Cloud", { aliases: ["GCP", "Google Cloud Platform", "pkg:@google-cloud/*", "pkg:google.cloud.*"] });
builtins(GCP, [["Cloud Run", []], ["BigQuery", []], ["Google Cloud Functions", []], ["GKE", ["Google Kubernetes Engine"]], ["Google Cloud Storage", ["GCS"]]]);
const CF = add("technology", "Cloudflare Workers", { aliases: ["Workers KV", "wrangler", "pkg:wrangler", "pkg:cloudflare:workers"] });
builtins(CF, [["Durable Objects", ["Durable Object"]], ["D1", ["Cloudflare D1"], "aliases"], ["R2", ["Cloudflare R2"], "aliases"]]);
add("technology", "Terraform", { aliases: ["HCL"] });

export const SEED_TERMS: readonly SeedTerm[] = SEED;
