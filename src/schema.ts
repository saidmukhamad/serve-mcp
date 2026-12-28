import type { DatabaseSync } from "node:sqlite";

// A URL belongs to the project slug and the original member identity. Removing
// the old project must not remove redirects. Deleting the member reserves its
// paths with a NULL target so another publication cannot inherit its links.
function migrateRoutes(db: DatabaseSync, fromV2: boolean) {
  if (fromV2) {
    db.exec(`
      DROP TRIGGER assign_project_route;
      DROP INDEX idx_route_member;
      ALTER TABLE project_routes RENAME TO project_routes_v2;
    `);
  }
  db.exec(`
    CREATE TABLE project_routes (
      project_slug TEXT NOT NULL,
      member_id TEXT REFERENCES publications(id) ON DELETE SET NULL,
      segment TEXT NOT NULL,
      PRIMARY KEY(project_slug, segment),
      UNIQUE(project_slug, member_id)
    );
    CREATE INDEX idx_route_member ON project_routes(member_id);

    CREATE TRIGGER assign_project_route AFTER UPDATE OF project_id ON publications
    WHEN NEW.project_id IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM project_routes
      WHERE project_slug=(SELECT slug FROM publications WHERE id=NEW.project_id) AND member_id=NEW.id
    )
    BEGIN
      INSERT INTO project_routes(project_slug, member_id, segment)
      SELECT owner, NEW.id, CASE
        WHEN short NOT IN ('r','f','') AND NOT EXISTS (
          SELECT 1 FROM project_routes WHERE project_slug=owner AND segment=short
        ) THEN short
        WHEN NOT EXISTS (
          SELECT 1 FROM project_routes WHERE project_slug=owner AND segment='~' || NEW.slug
        ) THEN '~' || NEW.slug
        ELSE '~' || NEW.slug || '~' || NEW.id END
      FROM (SELECT slug AS owner, CASE WHEN substr(NEW.slug,1,length(slug)+1)=slug || '-'
                        THEN substr(NEW.slug,length(slug)+2) ELSE NEW.slug END AS short
            FROM publications WHERE id=NEW.project_id);
    END;
  `);
  if (fromV2) {
    // Include former locations as well as today's memberships. A missing
    // owner must abort the migration instead of silently dropping a link.
    db.exec(`
      INSERT INTO project_routes(project_slug, member_id, segment)
      SELECT p.slug, r.member_id, r.segment FROM project_routes_v2 r
      LEFT JOIN publications p ON p.id=r.project_id;
      DROP TABLE project_routes_v2;
    `);
  } else {
    db.exec("UPDATE publications SET project_id=project_id WHERE project_id IS NOT NULL");
  }
  if (db.prepare("PRAGMA foreign_key_check").get() ||
      db.prepare("PRAGMA quick_check").get()?.quick_check !== "ok") {
    throw new Error("Project route migration failed consistency checks");
  }
  db.exec("PRAGMA user_version=3");
}

function checkSchema(db: DatabaseSync) {
  const has = (sql: string) => Boolean(db.prepare(sql).get());
  if (
    !has(
      "SELECT 1 FROM pragma_foreign_key_list('publications') WHERE [from]='project_id' AND [table]='publications' AND [to]='id' AND on_delete='RESTRICT'"
    ) ||
    !has("SELECT 1 FROM pragma_table_info('publications') WHERE name='project_pinned' AND [notnull]=1") ||
    !has("SELECT 1 FROM sqlite_master WHERE type='index' AND name='idx_project_recent'") ||
    !has("SELECT 1 FROM sqlite_master WHERE type='index' AND name='idx_shelf_recent'") ||
    !has("SELECT 1 FROM sqlite_master WHERE type='trigger' AND name='check_project_parent'") ||
    !has("SELECT 1 FROM sqlite_master WHERE type='trigger' AND name='protect_project_update'") ||
    !has("SELECT 1 FROM sqlite_master WHERE type='trigger' AND name='protect_project_delete'")
  ) {
    throw new Error("Incomplete serve-mcp project schema. Restore the registry backup before continuing.");
  }
}

// The initial schema predates user_version. Make upgrades atomic even if two
// stdio clients connect to the same shelf at the same time.
export function initializeSchema(db: DatabaseSync): void {
  db.exec("PRAGMA foreign_keys=ON");
  if (db.prepare("PRAGMA foreign_keys").get()?.foreign_keys !== 1) throw new Error("Foreign keys are disabled");
  db.exec("BEGIN IMMEDIATE");
  try {
    const version = db.prepare("PRAGMA user_version").get()?.user_version;
    if (version === 0) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS publications (
          id TEXT PRIMARY KEY, slug TEXT UNIQUE NOT NULL, title TEXT NOT NULL, description TEXT,
          latest_artifact_id TEXT NOT NULL, tags_json TEXT NOT NULL DEFAULT '[]',
          pinned INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS artifacts (
          id TEXT PRIMARY KEY, publication_id TEXT NOT NULL REFERENCES publications(id),
          kind TEXT NOT NULL, mime_type TEXT NOT NULL, sha256 TEXT NOT NULL, title TEXT NOT NULL,
          filename TEXT NOT NULL, size_bytes INTEGER NOT NULL DEFAULT 0, source_type TEXT NOT NULL,
          source_label TEXT, context_json TEXT NOT NULL DEFAULT '{}', renderer_json TEXT NOT NULL DEFAULT '{}',
          created_at TEXT NOT NULL, live INTEGER NOT NULL DEFAULT 0
        );
        CREATE INDEX IF NOT EXISTS idx_artifacts_pub ON artifacts(publication_id, created_at);
      `);
      const fields = db
        .prepare("PRAGMA table_info(artifacts)")
        .all()
        .map((row) => row.name);
      if (!fields.includes("context_json"))
        db.exec("ALTER TABLE artifacts ADD COLUMN context_json TEXT NOT NULL DEFAULT '{}'");
      if (!fields.includes("live")) db.exec("ALTER TABLE artifacts ADD COLUMN live INTEGER NOT NULL DEFAULT 0");
      // A NULL parent keeps every existing item at the root. Only a subsequent
      // explicit assignment changes membership.
      db.exec(`
        ALTER TABLE publications ADD COLUMN project_id TEXT REFERENCES publications(id) ON DELETE RESTRICT
          CHECK(project_id IS NULL OR project_id <> id);
        ALTER TABLE publications ADD COLUMN project_pinned INTEGER NOT NULL DEFAULT 0
          CHECK(project_pinned IN (0,1) AND (project_id IS NOT NULL OR project_pinned=0));
        CREATE INDEX idx_project_recent ON publications(project_id,project_pinned DESC,updated_at DESC,id);
        CREATE INDEX idx_shelf_recent ON publications(pinned DESC,updated_at DESC,id) WHERE project_id IS NULL;

        CREATE TRIGGER check_project_parent BEFORE UPDATE OF project_id ON publications
        WHEN NEW.project_id IS NOT NULL AND (
          NOT EXISTS (SELECT 1 FROM publications p JOIN artifacts a ON p.latest_artifact_id=a.id
                      WHERE p.id=NEW.project_id AND p.project_id IS NULL AND a.kind='project')
          OR EXISTS (SELECT 1 FROM artifacts WHERE id=NEW.latest_artifact_id AND kind='project')
        )
        BEGIN SELECT RAISE(ABORT, 'A project can only contain ordinary publications'); END;

        -- Older agents change the pointer before inserting the new artifact
        -- and delete revisions before the parent. Fail closed on grouped items.
        CREATE TRIGGER protect_project_update BEFORE UPDATE OF latest_artifact_id ON publications
        WHEN (OLD.project_id IS NOT NULL OR EXISTS (SELECT 1 FROM artifacts WHERE id=OLD.latest_artifact_id AND kind='project'))
          AND NOT EXISTS (SELECT 1 FROM artifacts WHERE id=NEW.latest_artifact_id AND publication_id=OLD.id
                          AND (kind='project')=(OLD.project_id IS NULL))
        BEGIN SELECT RAISE(ABORT, 'Reconnect with an updated serve-mcp to revise a project or its members'); END;

        CREATE TRIGGER protect_project_delete BEFORE DELETE ON artifacts
        WHEN EXISTS (SELECT 1 FROM publications WHERE id=OLD.publication_id AND project_id IS NOT NULL)
          OR (OLD.kind='project' AND EXISTS (SELECT 1 FROM publications WHERE project_id=OLD.publication_id))
        BEGIN SELECT RAISE(ABORT, 'Detach members before deleting project data'); END;
      `);
      if (
        db.prepare("PRAGMA foreign_key_check").get() ||
        db.prepare("PRAGMA quick_check").get()?.quick_check !== "ok" ||
        db
          .prepare(`SELECT 1 FROM publications p LEFT JOIN artifacts a
            ON a.id=p.latest_artifact_id AND a.publication_id=p.id WHERE a.id IS NULL`)
          .get()
      ) {
        throw new Error("Registry consistency check failed. Project migration rolled back.");
      }
      db.exec("PRAGMA user_version=1");
    } else if (version !== 1 && version !== 2 && version !== 3) {
      throw new Error(`Unsupported serve-mcp registry version ${version}`);
    }
    checkSchema(db);
    if (version !== 3) migrateRoutes(db, version === 2);
    if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='trigger' AND name='assign_project_route'").get() ||
        db.prepare(`SELECT 1 FROM publications p LEFT JOIN publications owner ON owner.id=p.project_id
          LEFT JOIN project_routes r ON r.project_slug=owner.slug AND r.member_id=p.id
          WHERE p.project_id IS NOT NULL AND r.segment IS NULL`).get()) {
      throw new Error("Incomplete project routes");
    }
    // Additive for v3 readers. A remote publisher can remember a link on its
    // own machine without a corresponding artifact row. Local deletions cascade.
    db.exec(`
      CREATE TABLE IF NOT EXISTS publisher_sessions (
        artifact_id TEXT PRIMARY KEY, agent TEXT NOT NULL, session_id TEXT NOT NULL, cwd TEXT NOT NULL
      );
      CREATE TRIGGER IF NOT EXISTS forget_publisher_session AFTER DELETE ON artifacts
      BEGIN DELETE FROM publisher_sessions WHERE artifact_id=OLD.id; END;
    `);
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}
