import { randomUUID } from "node:crypto";
import { dirname, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createHandoff, validatePassport } from "./operations.js";
import { stylePassportSchema, type StylePassport } from "./style.js";

/** Сохранённая редакция паспорта в локальном редакторе. */
export interface EditorRevision {
  /** Идентификатор стиля. */
  styleId: string;
  /** Порядковый номер редакции. */
  revision: number;
  /** Счётчик сохранений формы внутри редакции для конкурентного контроля. */
  version: number;
  /** Состояние редактирования или утверждения. */
  status: "draft" | "approved";
  /** Проверенная модель паспорта. */
  passport: StylePassport;
  /** Локальная запись анализа, если редакция открыта из черновика plan-2. */
  analysis: unknown | null;
  /** Время последнего сохранения в ISO 8601. */
  updatedAt: string;
}

/** Сводная запись библиотеки стилей. */
export interface EditorStyleSummary {
  /** Идентификатор стиля. */
  styleId: string;
  /** Название стиля для интерфейса. */
  title: string;
  /** Последняя сохранённая редакция. */
  latest: EditorRevision;
}

/** Результат оптимистичного сохранения формы. */
export type SaveRevisionResult =
  | {
      /** Сохранение прошло по актуальной базовой версии. */
      kind: "saved";
      /** Обновлённая черновая редакция. */
      revision: EditorRevision;
    }
  | {
      /** Обнаружена более новая редакция. */
      kind: "conflict";
      /** ID сохранённого конфликтующего черновика. */
      conflictId: string;
      /** Редакция, от которой начал редактировать клиент. */
      base: StylePassport;
      /** Последняя сохранённая редакция. */
      current: EditorRevision;
      /** Предложенное пользователем состояние формы. */
      proposed: StylePassport;
    };

/** Идентификатор редакции из строки конфликтующей записи SQLite. */
interface ConflictStyleRow {
  /** Идентификатор стиля конфликта. */
  style_id: string;
}

/** Строка конфликта, выбранная из базы SQLite. */
interface ConflictRecordRow {
  /** Стабильный ID конфликтующей формы. */
  id: string;
  /** Базовая редакция формы. */
  base_revision: number;
  /** JSON снимка, который редактировал первый пользователь. */
  base_json: string;
  /** JSON варианта, уже сохранённого первым редактором. */
  current_json: string;
  /** JSON формы, предложенной вторым редактором. */
  proposed_json: string;
  /** Время сохранения предложенной формы. */
  created_at: string;
}

/** Хэш, включённый в JSON-пакет `handoff`. */
interface HandoffDigest {
  /** SHA-256 сериализованного содержимого задания. */
  sha256: string;
}

/** Описание одной колонки таблицы SQLite. */
interface SqliteColumnInfo {
  /** Имя колонки, полученное из PRAGMA table_info. */
  name: string;
}

/** Конфликтующий черновик, готовый для показа в интерфейсе. */
export interface EditorConflict {
  /** Стабильный ID конфликтующей формы. */
  id: string;
  /** Номер редакции, от которой редактировалась форма. */
  baseRevision: number;
  /** Неизменяемый снимок формы, загруженной перед конфликтом. */
  base: StylePassport;
  /** Неизменяемый снимок формы, сохранённой первым редактором. */
  current: StylePassport;
  /** Сохранённый вариант пользователя. */
  proposed: StylePassport;
  /** Время сохранения варианта. */
  createdAt: string;
}

/** Снимок задания, сохранённый вместе с исходной редакцией. */
export interface EditorJob {
  /** Стабильный идентификатор задания. */
  id: string;
  /** Идентификатор стиля. */
  styleId: string;
  /** Редакция паспорта, из которой создано задание. */
  revision: number;
  /** Идентификатор брифа. */
  briefId: string;
  /** Неизменяемый JSON пакета передачи. */
  content: string;
  /** SHA-256 сохранённого пакета. */
  sha256: string;
  /** Время создания в ISO 8601. */
  createdAt: string;
}

/**
 * Хранит локальные стили, редакции, задания и неразрешённые правки в SQLite.
 * @param dataDirectory Каталог, выбранный пользователем при запуске приложения.
 */
export class EditorStore {
  /** SQLite-соединение, принадлежащее этому экземпляру хранилища. */
  private readonly database: DatabaseSync;

  /**
   * Открывает базу и создаёт таблицы при первом запуске.
   * @param dataDirectory Каталог хранения приложения.
   * @throws Ошибка файловой системы или SQLite при невозможности открыть базу.
   */
  public constructor(dataDirectory: string) {
    const databasePath = resolve(dataDirectory, "editor.sqlite");
    this.database = new DatabaseSync(databasePath);
    this.database.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA foreign_keys = ON;
      CREATE TABLE IF NOT EXISTS styles (
        style_id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS revisions (
        style_id TEXT NOT NULL REFERENCES styles(style_id),
        revision INTEGER NOT NULL,
        status TEXT NOT NULL CHECK(status IN ('draft', 'approved')),
        passport_json TEXT NOT NULL,
        analysis_json TEXT,
        version INTEGER NOT NULL DEFAULT 1,
        updated_at TEXT NOT NULL,
        PRIMARY KEY(style_id, revision)
      );
      CREATE TABLE IF NOT EXISTS jobs (
        id TEXT PRIMARY KEY,
        style_id TEXT NOT NULL,
        revision INTEGER NOT NULL,
        brief_id TEXT NOT NULL,
        content TEXT NOT NULL,
        sha256 TEXT NOT NULL,
        created_at TEXT NOT NULL,
        FOREIGN KEY(style_id, revision) REFERENCES revisions(style_id, revision)
      );
      CREATE TABLE IF NOT EXISTS conflict_drafts (
        id TEXT PRIMARY KEY,
        style_id TEXT NOT NULL,
        base_revision INTEGER NOT NULL,
        base_version INTEGER NOT NULL DEFAULT 1,
        base_json TEXT NOT NULL DEFAULT '{}',
        current_json TEXT NOT NULL DEFAULT '{}',
        proposed_json TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
    `);
    const revisionColumns = this.database.prepare("PRAGMA table_info(revisions)").all() as unknown as SqliteColumnInfo[];
    if (!revisionColumns.some(
      /** Определяет, требуется ли миграция версии записи редакции. */
      (column) => column.name === "version",
    )) {
      this.database.exec("ALTER TABLE revisions ADD COLUMN version INTEGER NOT NULL DEFAULT 1");
    }
    const conflictColumns = this.database.prepare("PRAGMA table_info(conflict_drafts)").all() as unknown as SqliteColumnInfo[];
    if (!conflictColumns.some(
      /** Определяет, требуется ли миграция снимка исходной формы конфликта. */
      (column) => column.name === "base_json",
    )) {
      this.database.exec("ALTER TABLE conflict_drafts ADD COLUMN base_json TEXT NOT NULL DEFAULT '{}' ");
    }
    if (!conflictColumns.some(
      /** Определяет, требуется ли миграция базового счётчика версии конфликта. */
      (column) => column.name === "base_version",
    )) {
      this.database.exec("ALTER TABLE conflict_drafts ADD COLUMN base_version INTEGER NOT NULL DEFAULT 1");
    }
    if (!conflictColumns.some(
      /** Определяет, требуется ли миграция снимка сохранённой версии конфликта. */
      (column) => column.name === "current_json",
    )) {
      this.database.exec("ALTER TABLE conflict_drafts ADD COLUMN current_json TEXT NOT NULL DEFAULT '{}' ");
    }
    this.database.exec(`
      UPDATE conflict_drafts
      SET base_json = COALESCE((SELECT passport_json FROM revisions WHERE revisions.style_id = conflict_drafts.style_id AND revisions.revision = conflict_drafts.base_revision), '{}')
      WHERE base_json = '{}';
      UPDATE conflict_drafts
      SET current_json = COALESCE((SELECT passport_json FROM revisions WHERE revisions.style_id = conflict_drafts.style_id ORDER BY revisions.revision DESC LIMIT 1), '{}')
      WHERE current_json = '{}';
    `);
  }

  /** Возвращает все стили с их последними редакциями. */
  public listStyles(): EditorStyleSummary[] {
    const rows = this.database.prepare(`
      SELECT s.style_id, s.title, r.revision, r.version, r.status, r.passport_json, r.analysis_json, r.updated_at
      FROM styles s JOIN revisions r ON r.style_id = s.style_id
      WHERE r.revision = (SELECT MAX(revision) FROM revisions WHERE style_id = s.style_id)
      ORDER BY s.title COLLATE NOCASE
    `).all() as Array<Record<string, string | number | null>>;
    return rows.map(
      /** Преобразует строку SQLite в обзор стиля с последней редакцией. */
      (row) => ({
      styleId: String(row.style_id),
      title: String(row.title),
      latest: this.revisionFromRow(row),
      }),
    );
  }

  /** Возвращает все редакции одного стиля от новой к старой. */
  public listRevisions(styleId: string): EditorRevision[] {
    const rows = this.database.prepare(`
      SELECT style_id, revision, version, status, passport_json, analysis_json, updated_at
      FROM revisions WHERE style_id = ? ORDER BY revision DESC
    `).all(styleId) as Array<Record<string, string | number | null>>;
    return rows.map(
      /** Преобразует каждую строку базы в сохранённую редакцию. */
      (row) => this.revisionFromRow(row),
    );
  }

  /** Возвращает указанную редакцию или null, если она отсутствует. */
  public getRevision(styleId: string, revision: number): EditorRevision | null {
    const row = this.database.prepare(`
      SELECT style_id, revision, version, status, passport_json, analysis_json, updated_at
      FROM revisions WHERE style_id = ? AND revision = ?
    `).get(styleId, revision) as Record<string, string | number | null> | undefined;
    return row ? this.revisionFromRow(row) : null;
  }

  /** Создаёт стиль с первой черновой редакцией. */
  public createStyle(title: string, passportInput: unknown, analysis: unknown | null = null): EditorRevision {
    const passport = this.parsePassport(passportInput);
    const timestamp = new Date().toISOString();
    this.database.exec("BEGIN IMMEDIATE");
    try {
      this.database.prepare("INSERT INTO styles(style_id, title, created_at) VALUES (?, ?, ?)")
        .run(passport.styleId, title, timestamp);
      this.database.prepare(`
        INSERT INTO revisions(style_id, revision, status, passport_json, analysis_json, updated_at)
        VALUES (?, ?, 'draft', ?, ?, ?)
      `).run(passport.styleId, passport.revision, JSON.stringify(passport), analysis ? JSON.stringify(analysis) : null, timestamp);
      this.database.exec("COMMIT");
    } catch (error) {
      this.database.exec("ROLLBACK");
      throw error;
    }
    return this.getRevision(passport.styleId, passport.revision) as EditorRevision;
  }

  /**
   * Сохраняет форму только если клиент редактировал актуальную редакцию.
   * Устаревший ввод записывается как отдельный конфликтующий черновик.
   */
  public saveRevision(
    styleId: string,
    baseRevision: number,
    baseVersion: number,
    passportInput: unknown,
    basePassportInput: unknown,
    analysis?: unknown | null,
  ): SaveRevisionResult {
    const proposed = this.parsePassport(passportInput);
    const basePassport = this.parsePassport(basePassportInput);
    if (proposed.styleId !== styleId) throw new Error("Идентификатор стиля формы не совпадает с выбранным стилем");
    if (basePassport.styleId !== styleId) throw new Error("Идентификатор исходного паспорта не совпадает с выбранным стилем");
    this.database.exec("BEGIN IMMEDIATE");
    try {
      const current = this.listRevisions(styleId)[0];
      if (!current) throw new Error(`Стиль ${styleId} не найден`);
      if (current.revision !== baseRevision || current.version !== baseVersion) {
        const conflictId = randomUUID();
        this.database.prepare(`
          INSERT INTO conflict_drafts(id, style_id, base_revision, base_version, base_json, current_json, proposed_json, created_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        `).run(conflictId, styleId, baseRevision, baseVersion, JSON.stringify(basePassport), JSON.stringify(current.passport), JSON.stringify(proposed), new Date().toISOString());
        this.database.exec("COMMIT");
        return {
          kind: "conflict",
          conflictId,
          base: basePassport,
          current,
          proposed,
        };
      }
      const timestamp = new Date().toISOString();
      const analysisJson = analysis === undefined ? current.analysis : analysis;
      if (current.status === "draft") {
        this.database.prepare(`
          UPDATE revisions SET passport_json = ?, analysis_json = ?, version = version + 1, updated_at = ? WHERE style_id = ? AND revision = ? AND status = 'draft' AND version = ?
        `).run(JSON.stringify(proposed), analysisJson === null ? null : JSON.stringify(analysisJson), timestamp, styleId, baseRevision, baseVersion);
        this.database.exec("COMMIT");
        return { kind: "saved", revision: this.getRevision(styleId, baseRevision) as EditorRevision };
      }
      const nextRevision = current.revision + 1;
      const nextPassport = stylePassportSchema.parse({ ...proposed, revision: nextRevision });
      this.database.prepare(`
        INSERT INTO revisions(style_id, revision, status, passport_json, analysis_json, version, updated_at)
        VALUES (?, ?, 'draft', ?, ?, ?, ?)
      `).run(styleId, nextRevision, JSON.stringify(nextPassport), analysisJson === null ? null : JSON.stringify(analysisJson), 1, timestamp);
      this.database.exec("COMMIT");
      return { kind: "saved", revision: this.getRevision(styleId, nextRevision) as EditorRevision };
    } catch (error) {
      this.database.exec("ROLLBACK");
      throw error;
    }
  }

  /** Утверждает черновик, не меняя сохранённый JSON паспорта. */
  public approveRevision(styleId: string, revision: number, baseVersion: number): EditorRevision {
    this.database.exec("BEGIN IMMEDIATE");
    try {
      const current = this.getRevision(styleId, revision);
      if (!current) throw new Error(`Редакция ${revision} стиля ${styleId} не найдена`);
      if (current.status === "approved") {
        this.database.exec("COMMIT");
        return current;
      }
      if (current.version !== baseVersion) throw new Error("Черновик изменён в другом окне; откройте актуальную версию перед утверждением");
      const result = this.database.prepare(`
        UPDATE revisions SET status = 'approved', version = version + 1, updated_at = ?
        WHERE style_id = ? AND revision = ? AND status = 'draft' AND version = ?
      `).run(new Date().toISOString(), styleId, revision, baseVersion);
      if (result.changes === 0) throw new Error("Не удалось утвердить редакцию из-за конкурентного изменения");
      this.database.exec("COMMIT");
      return this.getRevision(styleId, revision) as EditorRevision;
    } catch (error) {
      this.database.exec("ROLLBACK");
      throw error;
    }
  }

  /**
   * Разрешает конфликт выбранной или вручную объединённой формой.
   * Оба исходных черновика остаются доступны в таблице конфликтов.
   */
  public resolveConflict(conflictId: string, baseRevision: number, baseVersion: number, passportInput: unknown): EditorRevision {
    const row = this.database.prepare("SELECT style_id FROM conflict_drafts WHERE id = ?")
      .get(conflictId) as ConflictStyleRow | undefined;
    if (!row) throw new Error("Конфликтующий черновик не найден");
    const proposed = this.parsePassport(passportInput);
    if (proposed.styleId !== row.style_id) throw new Error("Идентификатор стиля конфликтующей формы не совпадает");
    this.database.exec("BEGIN IMMEDIATE");
    try {
      const current = this.listRevisions(row.style_id)[0];
      if (!current) throw new Error("Текущая редакция не найдена");
      if (current.revision !== baseRevision || current.version !== baseVersion) {
        throw new Error("Паспорт изменился после открытия конфликта; обновите редакцию и разрешите конфликт заново");
      }
      const nextRevision = current.revision + 1;
      const resolved = stylePassportSchema.parse({ ...proposed, revision: nextRevision });
      const timestamp = new Date().toISOString();
      this.database.prepare(`
        INSERT INTO revisions(style_id, revision, status, passport_json, analysis_json, updated_at)
        VALUES (?, ?, 'draft', ?, ?, ?)
      `).run(row.style_id, nextRevision, JSON.stringify(resolved), current.analysis === null ? null : JSON.stringify(current.analysis), timestamp);
      this.database.exec("COMMIT");
      return this.getRevision(row.style_id, nextRevision) as EditorRevision;
    } catch (error) {
      this.database.exec("ROLLBACK");
      throw error;
    }
  }

  /** Возвращает снимки заданий одного стиля. */
  public listJobs(styleId: string): EditorJob[] {
    const rows = this.database.prepare(`
      SELECT id, style_id, revision, brief_id, content, sha256, created_at
      FROM jobs WHERE style_id = ? ORDER BY created_at DESC
    `).all(styleId) as Array<Record<string, string | number>>;
    return rows.map(
      /** Преобразует строку базы в типизированный неизменяемый снимок задания. */
      (row) => ({
      id: String(row.id),
      styleId: String(row.style_id),
      revision: Number(row.revision),
      version: Number(row.version ?? 1),
      briefId: String(row.brief_id),
      content: String(row.content),
      sha256: String(row.sha256),
      createdAt: String(row.created_at),
      }),
    );
  }

  /** Создаёт неизменяемое задание из утверждённой редакции. */
  public createJob(styleId: string, revision: number, briefId: string): EditorJob {
    const stored = this.getRevision(styleId, revision);
    if (!stored) throw new Error(`Редакция ${revision} стиля ${styleId} не найдена`);
    if (stored.status !== "approved") throw new Error("Сначала утвердите редакцию паспорта");
    const content = createHandoff(stored.passport, briefId);
    const parsed = JSON.parse(content) as HandoffDigest;
    const job: EditorJob = {
      id: randomUUID(), styleId, revision, briefId, content,
      sha256: parsed.sha256, createdAt: new Date().toISOString(),
    };
    this.database.prepare(`
      INSERT INTO jobs(id, style_id, revision, brief_id, content, sha256, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(job.id, styleId, revision, briefId, content, job.sha256, job.createdAt);
    return job;
  }

  /** Возвращает все конфликтующие черновики для отображения в интерфейсе. */
  public listConflicts(styleId: string): EditorConflict[] {
    const rows = this.database.prepare(`
      SELECT id, base_revision, base_json, current_json, proposed_json, created_at FROM conflict_drafts
      WHERE style_id = ? ORDER BY created_at DESC
    `).all(styleId) as unknown as ConflictRecordRow[];
    return rows.map(
      /** Преобразует строку SQLite в доступный для разрешения конфликт. */
      (row) => ({
      id: row.id,
      baseRevision: row.base_revision,
      base: stylePassportSchema.parse(JSON.parse(row.base_json)),
      current: stylePassportSchema.parse(JSON.parse(row.current_json)),
      proposed: stylePassportSchema.parse(JSON.parse(row.proposed_json)),
      createdAt: row.created_at,
      }),
    );
  }

  /** Закрывает соединение с базой SQLite. */
  public close(): void {
    this.database.close();
  }

  /** Проверяет паспорт через общую схему и сообщает первую диагностическую ошибку. */
  private parsePassport(input: unknown): StylePassport {
    const issues = validatePassport(input);
    if (issues.length > 0) throw new Error(issues.join("\n"));
    return stylePassportSchema.parse(input);
  }

  /** Преобразует строку SQLite в типизированную редакцию. */
  private revisionFromRow(row: Record<string, string | number | null>): EditorRevision {
    return {
      styleId: String(row.style_id),
      revision: Number(row.revision),
      version: Number(row.version ?? 1),
      status: row.status === "approved" ? "approved" : "draft",
      passport: stylePassportSchema.parse(JSON.parse(String(row.passport_json))),
      analysis: row.analysis_json ? JSON.parse(String(row.analysis_json)) as unknown : null,
      updatedAt: String(row.updated_at),
    };
  }
}
