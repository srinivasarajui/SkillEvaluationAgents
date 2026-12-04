/**
 * The fixed permission catalog. Roles are sets of these; admins build roles from them in the console.
 * Add new permissions here (and gate routes with them); the system Admin role gets them automatically.
 */
export const PERMISSION_CATALOG = [
  { id: "dashboard.view", group: "Overview", label: "View the dashboard", description: "See activity, scores by topic and pass rates, and the AI model settings." },
  { id: "topics.manage", group: "Content", label: "Manage topics", description: "Create, rename and delete topics and sub-topics." },
  { id: "questions.manage", group: "Content", label: "Manage the question bank", description: "Write, generate, edit, activate and retire bank questions." },
  { id: "tests.manage", group: "Tests", label: "Manage tests", description: "Create, edit and delete draft tests." },
  { id: "tests.publish", group: "Tests", label: "Publish tests", description: "Publish and archive tests." },
  { id: "invitations.manage", group: "Test takers", label: "Invite test takers", description: "Invite people to tests, revoke invitations, and give test takers accounts." },
  { id: "sessions.view", group: "Results", label: "View results", description: "See sessions, answers, scores and reports." },
  { id: "sessions.review", group: "Results", label: "Review results", description: "Override scores and re-run evaluations." },
  { id: "users.manage", group: "Administration", label: "Manage staff users", description: "Invite staff, change their roles, suspend and delete users." },
  { id: "roles.manage", group: "Administration", label: "Manage roles", description: "Create, edit and delete roles." },
] as const;

export type Permission = (typeof PERMISSION_CATALOG)[number]["id"];

export const ALL_PERMISSIONS: readonly Permission[] = PERMISSION_CATALOG.map((p) => p.id);

/** zod-friendly tuple of permission ids. */
export const PERMISSION_IDS = ALL_PERMISSIONS as unknown as [Permission, ...Permission[]];

export const isPermission = (p: string): p is Permission => (ALL_PERMISSIONS as readonly string[]).includes(p);

/** The built-in Admin role: undeletable, uneditable, and holds every permission. */
export const ADMIN_ROLE_ID = "role_admin";
