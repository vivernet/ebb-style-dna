import { randomUUID } from "node:crypto";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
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

/** Условие стилевого описания в слепом сравнении. */
export type StudyCondition = "short-prompt" | "free-description" | "passport";

/** Слот исследования с полями, доступными только после раскрытия. */
export interface AssetStudySlot {
  /** Стабильный ID слота. */
  id: string;
  /** Стабильный идентификатор объекта в матрице. */
  caseId: string;
  /** Категория игрового объекта. */
  category: "symbol" | "character" | "environment" | "ui";
  /** ID брифа из утверждённого паспорта. */
  briefId: string;
  /** Описание нового объекта. */
  subject: string;
  /** Условие эксперимента, скрываемое до раскрытия. */
  condition: StudyCondition;
  /** Номер независимого повтора. */
  replicate: 1 | 2;
  /** Случайный ID для показа оценщику. */
  blindId: string;
  /** Случайная позиция результата в оценочном порядке. */
  sortOrder: number;
  /** Точный промпт сохранённой попытки. */
  prompt: string;
  /** ID задания, связанного с этим слотом. */
  jobId: string;
  /** ID сохранённой попытки. */
  attemptId: string;
  /** Текущий статус исполнения. */
  status: ExecutionStatus | "blocked";
  /** Безопасная причина блокировки или ошибки. */
  statusNote?: string;
  /** Принятые результаты, если попытка завершилась. */
  result?: unknown;
  /** Сохранённая оценка. */
  rating?: unknown;
}

/** Неизменяемые поля, записываемые при создании слота исследования. */
export type NewAssetStudySlot = Pick<AssetStudySlot,
  "caseId" | "category" | "briefId" | "subject" | "condition" | "replicate" | "blindId" | "sortOrder" | "prompt" | "jobId" | "attemptId"
>;

/** Краткое описание исследования и его состояния. */
export interface AssetStudy {
  /** Устойчивый ID исследования. */
  id: string;
  /** Стиль паспорта. */
  styleId: string;
  /** Утверждённая редакция паспорта. */
  revision: number;
  /** Время создания матрицы. */
  createdAt: string;
  /** Время отдельного подтверждения внешнего запуска. */
  authorizedAt?: string;
  /** Время раскрытия слепого соответствия. */
  revealedAt?: string;
}

/** Поля одной сохранённой оценки ассета. */
export interface AssetStudyRating {
  /** Итог технического осмотра. */
  technicalStatus: "pass" | "fail";
  /** Заметка о визуальной чистоте границы на светлом и тёмном фоне. */
  edgeNote: string;
  /** Оценка каждого пункта брифа. */
  briefScores: StudyCriterionScore[];
  /** Оценка каждого применимого ID правила. */
  ruleScores: StudyRuleScore[];
  /** Решение владельца о художественной пригодности. */
  artisticDecision: "suitable" | "unsuitable" | "pending";
  /** Дополнительное пояснение к решению. */
  artisticNote: string;
}

/** Оценка одного пункта брифа. */
export interface StudyCriterionScore {
  /** Идентификатор критерия брифа. */
  criterionId: string;
  /** Набранный балл либо неприменимость критерия. */
  score: 0 | 1 | 2 | "N/A";
  /** Наблюдаемое основание оценки. */
  note: string;
}

/** Оценка одного правила стилевого паспорта. */
export interface StudyRuleScore {
  /** Стабильный ID правила паспорта. */
  ruleId: string;
  /** Набранный балл либо неприменимость правила. */
  score: 0 | 1 | 2 | "N/A";
  /** Наблюдаемое основание оценки. */
  note: string;
}

/** Версия применённых миграций в таблице SQLite. */
interface MigrationVersionRow {
  /** Максимальная зарегистрированная версия схемы. */
  version: number | null;
}

/** Ссылка слота на исследование при блокировке. */
interface StudySlotStudyRow {
  /** ID исследования, которому принадлежит слот. */
  study_id: string;
  /** Время раскрытия условий либо null, если они ещё скрыты. */
  revealed_at?: string | null;
  /** Статус связанной попытки исполнения. */
  attempt_status?: string;
  /** JSON принятого результата попытки. */
  result_json?: string | null;
}

/** Поля допуска исследования к внешнему вызову. */
interface StudyAttemptGateRow {
  /** Время отдельного подтверждения серии либо null. */
  authorized_at: string | null;
  /** Причина блокировки слота либо null. */
  status_note: string | null;
}

/** Строка сохранённой оценки из SQLite. */
interface StudyRatingRow {
  /** Маркер технической оценки либо null без оценки. */
  technical_status: string | null;
  /** Осмотр границы силуэта. */
  edge_note: string | null;
  /** JSON оценок требований брифа. */
  brief_scores_json: string | null;
  /** JSON оценок ID правил паспорта. */
  rule_scores_json: string | null;
  /** Решение владельца о художественной пригодности. */
  artistic_decision: string | null;
  /** Пояснение к решению владельца. */
  artistic_note: string | null;
}

/** Количество слотов без оценки перед раскрытием. */
interface StudyCompletionCountRow {
  /** Число доступных непомеченных слотов. */
  count: number;
}

/** Состояние раскрытия исследования для проверки общей точки входа. */
interface StudyRevealStateRow {
  /** Время раскрытия условий либо null до решения владельца. */
  revealed_at: string | null;
}

/** Минимальные сведения о файлах принятого результата для проверки оценки. */
interface StudyStoredResultRow {
  /** Список принятых графических файлов. */
  assets?: unknown[];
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

/** Изменяемые диагностические поля состояния попытки. */
interface ExecutionAttemptDetails {
  /** Идентификатор ответа провайдера после отправки. */
  providerResponseId?: string;
  /** Безопасная ошибка без учётных данных. */
  errorMessage?: string;
}

/** Сохранённая ссылка на растровый файл в данных результата. */
interface AcceptedExecutionAsset {
  /** Путь файла внутри каталога данных. */
  path?: unknown;
  /** Имя файла для пересборки ссылки после переноса каталога. */
  filename?: unknown;
}

/** Сохранённый результат попытки для поиска принятых файлов. */
interface AcceptedExecutionResult {
  /** Принятые файлы результата. */
  assets?: AcceptedExecutionAsset[];
  /** Исходники до локальной нормализации. */
  sourceAssets?: AcceptedExecutionAsset[];
}

/** Запись JSON результата, выбранная из базы. */
interface ExecutionResultRow {
  /** Идентификатор попытки, задающий каталог принятых файлов. */
  attempt_id: string;
  /** JSON принятых метаданных или null. */
  result_json: string | null;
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
      CREATE TABLE IF NOT EXISTS studio_transfers (
        session_id TEXT PRIMARY KEY, hashes_json TEXT NOT NULL, recipient TEXT NOT NULL, confirmed_at TEXT NOT NULL
      );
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
      CREATE TABLE IF NOT EXISTS execution_attempts (
        attempt_id TEXT PRIMARY KEY,
        job_id TEXT NOT NULL REFERENCES jobs(id),
        status TEXT NOT NULL CHECK(status IN ('queued','running','succeeded','failed','cancelled','needs-reconciliation')),
        mode TEXT NOT NULL CHECK(mode IN ('agent','openai')),
        manifest_json TEXT NOT NULL,
        request_sha256 TEXT NOT NULL,
        provider_response_id TEXT,
        response_sha256 TEXT,
        result_json TEXT,
        error_message TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE(job_id, attempt_id)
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
    this.migrateStudySchema();
  }

  /** Применяет идемпотентную транзакционную миграцию исследований plan-5. */
  private migrateStudySchema(): void {
    this.database.exec(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version INTEGER PRIMARY KEY,
        applied_at TEXT NOT NULL
      );
    `);
    const row = this.database.prepare("SELECT MAX(version) AS version FROM schema_migrations").get() as unknown as MigrationVersionRow;
    if ((row.version ?? 0) >= 1) return;
    this.database.exec("BEGIN IMMEDIATE");
    try {
      this.database.exec(`
        CREATE TABLE IF NOT EXISTS asset_studies (
          id TEXT PRIMARY KEY,
          style_id TEXT NOT NULL,
          revision INTEGER NOT NULL,
          created_at TEXT NOT NULL,
          authorized_at TEXT,
          revealed_at TEXT
        );
        CREATE TABLE IF NOT EXISTS study_slots (
          id TEXT PRIMARY KEY,
          study_id TEXT NOT NULL REFERENCES asset_studies(id) ON DELETE CASCADE,
          case_id TEXT NOT NULL,
          category TEXT NOT NULL CHECK(category IN ('symbol','character','environment','ui')),
          brief_id TEXT NOT NULL,
          subject TEXT NOT NULL,
          condition TEXT NOT NULL CHECK(condition IN ('short-prompt','free-description','passport')),
          replicate INTEGER NOT NULL CHECK(replicate IN (1,2)),
          blind_id TEXT NOT NULL UNIQUE,
          sort_order INTEGER NOT NULL,
          prompt TEXT NOT NULL,
          job_id TEXT NOT NULL REFERENCES jobs(id),
          attempt_id TEXT NOT NULL REFERENCES execution_attempts(attempt_id),
          status_note TEXT,
          UNIQUE(study_id, case_id, condition, replicate)
        );
        CREATE INDEX IF NOT EXISTS study_slots_order ON study_slots(study_id, sort_order);
        CREATE TABLE IF NOT EXISTS study_ratings (
          slot_id TEXT PRIMARY KEY REFERENCES study_slots(id) ON DELETE CASCADE,
          technical_status TEXT NOT NULL CHECK(technical_status IN ('pass','fail')),
          edge_note TEXT NOT NULL,
          brief_scores_json TEXT NOT NULL,
          rule_scores_json TEXT NOT NULL,
          artistic_decision TEXT NOT NULL CHECK(artistic_decision IN ('suitable','unsuitable','pending')),
          artistic_note TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS study_events (
          id TEXT PRIMARY KEY,
          study_id TEXT NOT NULL REFERENCES asset_studies(id) ON DELETE CASCADE,
          event_type TEXT NOT NULL,
          details_json TEXT NOT NULL,
          created_at TEXT NOT NULL
        );
      `);
      this.database.prepare("INSERT INTO schema_migrations(version, applied_at) VALUES (1, ?)").run(new Date().toISOString());
      this.database.exec("COMMIT");
    } catch (error) {
      this.database.exec("ROLLBACK");
      throw error;
    }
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

  /** Регистрирует только подтверждённую передачу, без ключа и самих изображений. */
  public recordStudioTransfer(id: string, hashes: string[], confirmedAt: string): void {
    this.database.prepare("INSERT INTO studio_transfers VALUES (?, ?, 'openai:responses', ?)")
      .run(id, JSON.stringify(hashes), confirmedAt);
  }

  /** Атомарно добавляет подтверждённые объекты, не затирая другую вкладку или черновик. */
  public appendStudioImages(base: EditorRevision, additions: StylePassport["briefs"]): number {
    /** Новый снимок содержит и старые объекты для повторной генерации. */
    const next = this.parsePassport({ ...base.passport, revision: base.revision+1, briefs: [...base.passport.briefs, ...additions] });
    /** Единственная SQL-команда проверяет неизменность базы и отсутствие более свежих правок. */
    const result = this.database.prepare(`
      INSERT INTO revisions(style_id, revision, status, passport_json, analysis_json, updated_at)
      SELECT style_id, revision+1, 'approved', ?, analysis_json, ? FROM revisions
      WHERE style_id=? AND revision=? AND version=? AND status='approved'
        AND revision=(SELECT MAX(revision) FROM revisions WHERE style_id=?)
    `).run(JSON.stringify(next), new Date().toISOString(), base.styleId, base.revision, base.version, base.styleId);
    if (!result.changes) throw new Error("Игра изменилась в другом окне. Откройте её заново и проверьте список.");
    return next.revision;
  }

  /** Создаёт первую редакцию. Мастер может зафиксировать явное утверждение в той же транзакции. */
  public createStyle(title: string, passportInput: unknown, analysis: unknown | null = null, status: EditorRevision["status"] = "draft"): EditorRevision {
    const passport = this.parsePassport(passportInput);
    const timestamp = new Date().toISOString();
    this.database.exec("BEGIN IMMEDIATE");
    try {
      this.database.prepare("INSERT INTO styles(style_id, title, created_at) VALUES (?, ?, ?)")
        .run(passport.styleId, title, timestamp);
      this.database.prepare(`
        INSERT INTO revisions(style_id, revision, status, passport_json, analysis_json, updated_at)
        VALUES (?, ?, ?, ?, ?, ?)
      `).run(passport.styleId, passport.revision, status, JSON.stringify(passport), analysis ? JSON.stringify(analysis) : null, timestamp);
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

  /** Возвращает неизменяемый handoff пакет по ID задания. */
  public getJob(jobId: string): EditorJob | null {
    const row = this.database.prepare(`
      SELECT id, style_id, revision, brief_id, content, sha256, created_at
      FROM jobs WHERE id = ?
    `).get(jobId) as Record<string, string | number> | undefined;
    return row ? {
      id: String(row.id), styleId: String(row.style_id), revision: Number(row.revision), briefId: String(row.brief_id),
      content: String(row.content), sha256: String(row.sha256), createdAt: String(row.created_at),
    } : null;
  }

  /** Создаёт атомарную матрицу слепого исследования из 48 слотов. */
  public createAssetStudy(styleId: string, revision: number, slots: NewAssetStudySlot[]): AssetStudy {
    if (slots.length !== 48) throw new Error("Исследование должно содержать ровно 48 слотов");
    const storedRevision = this.getRevision(styleId, revision);
    if (!storedRevision || storedRevision.status !== "approved") throw new Error("Исследованию нужна утверждённая редакция паспорта");
    const categories = new Map<string, Set<string>>();
    const coverage = new Map<string, Set<string>>();
    const blindIds = new Set<string>();
    for (const slot of slots) {
      categories.set(slot.category, categories.get(slot.category) ?? new Set<string>());
      categories.get(slot.category)?.add(slot.caseId);
      const key = `${slot.caseId}:${slot.condition}`;
      coverage.set(key, coverage.get(key) ?? new Set<string>());
      if (coverage.get(key)?.has(String(slot.replicate))) throw new Error("Повтор исследования задан дважды");
      coverage.get(key)?.add(String(slot.replicate));
      if (blindIds.has(slot.blindId)) throw new Error("ID оценщика должны быть уникальны");
      blindIds.add(slot.blindId);
      const job = this.getJob(slot.jobId);
      const attempt = this.getExecutionAttempt(slot.attemptId);
      if (!job || !attempt || job.styleId !== styleId || job.revision !== revision || job.briefId !== slot.briefId || attempt.jobId !== slot.jobId) {
        throw new Error("Слот исследования ссылается на несовпадающее задание или попытку");
      }
    }
    if (categories.size !== 4 || [...categories.values()].some(
      /** Проверяет, что на каждую категорию приходится ровно два объекта. */
      (cases) => cases.size !== 2,
    )) throw new Error("Для каждой из четырёх категорий нужны два объекта");
    for (const caseId of new Set(slots.map(
      /** Собирает уникальные ID объектов матрицы. */
      (slot) => slot.caseId,
    ))) {
      for (const condition of ["short-prompt", "free-description", "passport"] as const) {
        if (coverage.get(`${caseId}:${condition}`)?.size !== 2) throw new Error("Каждый объект должен иметь два прогона для каждого из трёх условий");
      }
    }
    const studyId = randomUUID();
    const createdAt = new Date().toISOString();
    this.database.exec("BEGIN IMMEDIATE");
    try {
      this.database.prepare("INSERT INTO asset_studies(id, style_id, revision, created_at) VALUES (?, ?, ?, ?)").run(studyId, styleId, revision, createdAt);
      const insert = this.database.prepare(`
        INSERT INTO study_slots(id,study_id,case_id,category,brief_id,subject,condition,replicate,blind_id,sort_order,prompt,job_id,attempt_id)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)
      `);
      for (const slot of slots) insert.run(
        randomUUID(), studyId, slot.caseId, slot.category, slot.briefId, slot.subject, slot.condition,
        slot.replicate, slot.blindId, slot.sortOrder, slot.prompt, slot.jobId, slot.attemptId,
      );
      this.database.prepare("INSERT INTO study_events(id,study_id,event_type,details_json,created_at) VALUES(?,?,?,?,?)")
        .run(randomUUID(), studyId, "prepared", JSON.stringify({ slots: 48 }), createdAt);
      this.database.exec("COMMIT");
    } catch (error) {
      this.database.exec("ROLLBACK");
      throw error;
    }
    const study = this.getAssetStudy(studyId);
    if (!study) throw new Error("Исследование не сохранилось");
    return study;
  }

  /** Возвращает исследования стиля от новых к старым. */
  public listAssetStudies(styleId: string): AssetStudy[] {
    const rows = this.database.prepare("SELECT * FROM asset_studies WHERE style_id=? ORDER BY created_at DESC").all(styleId) as Array<Record<string, unknown>>;
    return rows.map(
      /** Преобразует строку SQLite в обзор исследования. */
      (row) => this.assetStudyFromRow(row),
    );
  }

  /** Возвращает сохранённое исследование или null для неизвестного ID. */
  public getAssetStudy(studyId: string): AssetStudy | null {
    const row = this.database.prepare("SELECT * FROM asset_studies WHERE id=?").get(studyId) as Record<string, unknown> | undefined;
    return row ? this.assetStudyFromRow(row) : null;
  }

  /** Возвращает внутренние слоты исследования, включая закрытые условия. */
  public listAssetStudySlots(studyId: string): AssetStudySlot[] {
    const rows = this.database.prepare(`
      SELECT s.*, a.status AS attempt_status, a.error_message, a.result_json, r.technical_status, r.edge_note,
        r.brief_scores_json, r.rule_scores_json, r.artistic_decision, r.artistic_note
      FROM study_slots s JOIN execution_attempts a ON a.attempt_id=s.attempt_id
      LEFT JOIN study_ratings r ON r.slot_id=s.id
      WHERE s.study_id=? ORDER BY s.sort_order
    `).all(studyId) as Array<Record<string, unknown> & StudyRatingRow>;
    return rows.map(
      /** Преобразует слот, статус выполнения и оценку в сохранённую модель. */
      (row) => {
      const isBlocked = typeof row.status_note === "string" && Boolean(row.status_note);
      const rating = row.technical_status === null ? undefined : {
        technicalStatus: String(row.technical_status), edgeNote: String(row.edge_note),
        briefScores: JSON.parse(String(row.brief_scores_json)), ruleScores: JSON.parse(String(row.rule_scores_json)),
        artisticDecision: String(row.artistic_decision), artisticNote: String(row.artistic_note),
      };
      return {
        id: String(row.id), caseId: String(row.case_id), category: String(row.category) as AssetStudySlot["category"],
        briefId: String(row.brief_id), subject: String(row.subject), condition: String(row.condition) as StudyCondition,
        replicate: Number(row.replicate) as 1 | 2, blindId: String(row.blind_id), sortOrder: Number(row.sort_order),
        prompt: String(row.prompt), jobId: String(row.job_id), attemptId: String(row.attempt_id),
        status: isBlocked ? "blocked" : String(row.attempt_status) as ExecutionStatus,
        ...(row.status_note ? { statusNote: String(row.status_note) } : row.error_message ? { statusNote: String(row.error_message) } : {}),
        ...(row.result_json ? { result: JSON.parse(String(row.result_json)) } : {}),
        ...(rating ? { rating } : {}),
      };
      },
    );
  }

  /** Помечает слот заблокированным с безопасным объяснением причины. */
  public blockAssetStudySlot(slotId: string, reason: string): void {
    const safeReason = reason.trim().slice(0, 1000);
    if (!safeReason) throw new Error("Укажите причину блокировки слота");
    const row = this.database.prepare("SELECT study_id FROM study_slots WHERE id=?").get(slotId) as StudySlotStudyRow | undefined;
    if (!row) throw new Error("Слот исследования не найден");
    const changed = this.database.prepare(`
      UPDATE study_slots SET status_note=? WHERE id=? AND attempt_id IN
      (SELECT attempt_id FROM execution_attempts WHERE status IN ('queued','needs-reconciliation'))
    `).run(safeReason, slotId);
    if (changed.changes !== 1) throw new Error("Слот уже запущен или закрыт и не может быть заблокирован");
    this.database.prepare("INSERT INTO study_events(id,study_id,event_type,details_json,created_at) VALUES(?,?,?,?,?)")
      .run(randomUUID(), row.study_id, "slot-blocked", JSON.stringify({ slotId, reason: safeReason }), new Date().toISOString());
  }

  /** Проверяет отдельное подтверждение и отсутствие блокировки перед внешним вызовом. */
  public isStudyExecutionRunnable(attemptId: string): boolean {
    const row = this.database.prepare(`
      SELECT st.authorized_at, s.status_note FROM study_slots s JOIN asset_studies st ON st.id=s.study_id
      WHERE s.attempt_id=?
    `).get(attemptId) as StudyAttemptGateRow | undefined;
    return !row || Boolean(row.authorized_at) && !row.status_note;
  }

  /** Скрывает попытку исследования от общего редактора до раскрытия условий. */
  public isExecutionAttemptHidden(attemptId: string): boolean {
    const row = this.database.prepare(`
      SELECT st.revealed_at FROM study_slots s JOIN asset_studies st ON st.id=s.study_id WHERE s.attempt_id=?
    `).get(attemptId) as unknown as StudyRevealStateRow | undefined;
    return Boolean(row && !row.revealed_at);
  }

  /** Записывает отдельное решение владельца запустить подготовленную серию. */
  public authorizeAssetStudy(studyId: string): AssetStudy {
    const now = new Date().toISOString();
    const changed = this.database.prepare("UPDATE asset_studies SET authorized_at=? WHERE id=? AND authorized_at IS NULL AND revealed_at IS NULL").run(now, studyId);
    if (changed.changes !== 1) {
      const existing = this.getAssetStudy(studyId);
      if (!existing) throw new Error("Исследование не найдено");
      if (existing.authorizedAt) return existing;
      throw new Error("Исследование нельзя разрешить в текущем состоянии");
    }
    this.database.prepare("INSERT INTO study_events(id,study_id,event_type,details_json,created_at) VALUES(?,?,?,?,?)")
      .run(randomUUID(), studyId, "external-series-authorized", "{}", now);
    const study = this.getAssetStudy(studyId);
    if (!study) throw new Error("Исследование не найдено");
    return study;
  }

  /** Сохраняет оценки одного результата до раскрытия условия. */
  public saveAssetStudyRating(slotId: string, rating: AssetStudyRating): void {
    const row = this.database.prepare(`
      SELECT s.study_id,st.revealed_at,a.status AS attempt_status,a.result_json FROM study_slots s
      JOIN asset_studies st ON st.id=s.study_id JOIN execution_attempts a ON a.attempt_id=s.attempt_id WHERE s.id=?
    `).get(slotId) as unknown as StudySlotStudyRow | undefined;
    if (!row) throw new Error("Слот исследования не найден");
    if (row.revealed_at) throw new Error("Оценки заблокированы после раскрытия условий");
    if (row.attempt_status !== "succeeded" || !row.result_json) throw new Error("Оценивать можно только принятый результат");
    if (!rating.edgeNote.trim()) throw new Error("Для оценки обязательно опишите край силуэта при 100% и 400% на светлом и тёмном фоне");
    const result = JSON.parse(row.result_json) as StudyStoredResultRow;
    if (!result.assets?.length) throw new Error("У попытки нет доступного графического результата");
    if ([...rating.briefScores, ...rating.ruleScores].some(
      /** Требует основание для невыполненного или неприменимого критерия. */
      (score) => ((score.score === 0 || score.score === 1 || score.score === "N/A") && !score.note.trim()),
    )) {
      throw new Error("Для оценки 0, 1 или N/A требуется пояснение");
    }
    this.database.prepare(`
      INSERT INTO study_ratings(slot_id,technical_status,edge_note,brief_scores_json,rule_scores_json,artistic_decision,artistic_note,updated_at)
      VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(slot_id) DO UPDATE SET
      technical_status=excluded.technical_status,edge_note=excluded.edge_note,brief_scores_json=excluded.brief_scores_json,
      rule_scores_json=excluded.rule_scores_json,artistic_decision=excluded.artistic_decision,artistic_note=excluded.artistic_note,updated_at=excluded.updated_at
    `).run(slotId, rating.technicalStatus, rating.edgeNote, JSON.stringify(rating.briefScores), JSON.stringify(rating.ruleScores), rating.artisticDecision, rating.artisticNote, new Date().toISOString());
  }

  /** Раскрывает скрытое соответствие только после оценки всех доступных слотов. */
  public revealAssetStudy(studyId: string): AssetStudy {
    const study = this.getAssetStudy(studyId);
    if (!study) throw new Error("Исследование не найдено");
    if (study.revealedAt) return study;
    const remaining = this.database.prepare(`
      SELECT COUNT(*) AS count FROM study_slots s JOIN execution_attempts a ON a.attempt_id=s.attempt_id
      LEFT JOIN study_ratings r ON r.slot_id=s.id
      WHERE s.study_id=? AND COALESCE(s.status_note,'')='' AND a.status!='failed'
        AND (r.slot_id IS NULL OR r.artistic_decision='pending')
    `).get(studyId) as unknown as StudyCompletionCountRow;
    if (remaining.count > 0) throw new Error("Сначала оцените доступные результаты и зафиксируйте решение о художественной пригодности либо отметьте слоты как BLOCKED/failed");
    const now = new Date().toISOString();
    this.database.prepare("UPDATE asset_studies SET revealed_at=? WHERE id=? AND revealed_at IS NULL").run(now, studyId);
    this.database.prepare("INSERT INTO study_events(id,study_id,event_type,details_json,created_at) VALUES(?,?,?,?,?)")
      .run(randomUUID(), studyId, "conditions-revealed", JSON.stringify({ ownerConfirmed: true }), now);
    const revealed = this.getAssetStudy(studyId);
    if (!revealed) throw new Error("Не удалось раскрыть исследование");
    return revealed;
  }

  /** Преобразует строку таблицы исследований в публичную сводку. */
  private assetStudyFromRow(row: Record<string, unknown>): AssetStudy {
    return {
      id: String(row.id), styleId: String(row.style_id), revision: Number(row.revision), createdAt: String(row.created_at),
      ...(row.authorized_at ? { authorizedAt: String(row.authorized_at) } : {}),
      ...(row.revealed_at ? { revealedAt: String(row.revealed_at) } : {}),
    };
  }

  /**
   * Создаёт новую сохраняемую попытку исполнения.
   * @param attemptId Уникальный идентификатор попытки.
   * @param jobId Существующее задание из утверждённой редакции.
   * @param mode Способ исполнения: внешний агент или OpenAI.
   * @param manifest Проверенный переносимый манифест.
   * @param requestSha256 Контрольная сумма точного запроса.
   * @throws Ошибка SQLite при дублировании попытки или неизвестном задании.
   */
  public createExecutionAttempt(
    attemptId: string,
    jobId: string,
    mode: "agent" | "openai",
    manifest: unknown,
    requestSha256: string,
  ): void {
    const now = new Date().toISOString();
    this.database.prepare(`
      INSERT INTO execution_attempts(attempt_id,job_id,status,mode,manifest_json,request_sha256,created_at,updated_at)
      VALUES(?,?,'queued',?,?,?,?,?)
    `).run(attemptId, jobId, mode, JSON.stringify(manifest), requestSha256, now, now);
  }

  /** Возвращает попытку и результат либо null, если ID неизвестен. */
  public getExecutionAttempt(attemptId: string): ExecutionAttempt | null {
    const row = this.database.prepare("SELECT * FROM execution_attempts WHERE attempt_id = ?").get(attemptId) as Record<string, unknown> | undefined;
    return row ? this.executionAttemptFromRow(row) : null;
  }

  /** Возвращает все попытки задания в хронологическом порядке. */
  public listExecutionAttempts(jobId: string): ExecutionAttempt[] {
    const rows = this.database.prepare("SELECT * FROM execution_attempts WHERE job_id = ? ORDER BY created_at").all(jobId) as Array<Record<string, unknown>>;
    return rows.map(
      /** Преобразует сохранённую попытку для сервисного слоя. */
      (row) => this.executionAttemptFromRow(row),
    );
  }

  /** Возвращает попытки, которые остались незавершёнными при остановке процесса. */
  public listInterruptedExecutionAttempts(): ExecutionAttempt[] {
    const rows = this.database.prepare("SELECT * FROM execution_attempts WHERE status = 'running'").all() as Array<Record<string, unknown>>;
    return rows.map(
      /** Преобразует остановленную попытку для безопасного восстановления. */
      (row) => this.executionAttemptFromRow(row),
    );
  }

  /**
   * Атомарно обновляет незавершённую попытку. Запоздалый ответ не меняет итог
   * и не лишает принятые файлы защиты от очистки при перезапуске.
   * @param attemptId Идентификатор записи в очереди.
   * @param status Новое состояние, пока попытка остаётся открытой.
   * @param details Полученный внешний ID или сообщение об ошибке, если есть.
   */
  public updateExecutionAttempt(
    attemptId: string,
    status: ExecutionStatus,
    details: ExecutionAttemptDetails = {},
  ): void {
    this.database.prepare(`
      UPDATE execution_attempts SET status = ?, provider_response_id = COALESCE(?, provider_response_id),
      error_message = ?, updated_at = ? WHERE attempt_id = ?
      AND status IN ('queued', 'running', 'needs-reconciliation')
    `).run(status, details.providerResponseId ?? null, details.errorMessage ?? null, new Date().toISOString(), attemptId);
  }

  /** Атомарно переводит ожидающую OpenAI попытку в running ровно один раз. */
  public claimOpenAiAttempt(attemptId: string): boolean {
    const changed = this.database.prepare(`
      UPDATE execution_attempts SET status='running', error_message=NULL, updated_at=?
      WHERE attempt_id=? AND mode='openai' AND status='queued'
    `).run(new Date().toISOString(), attemptId);
    return changed.changes === 1;
  }

  /** Атомарно переводит внешнюю попытку из queued в running только один раз. */
  public claimAgentAttempt(attemptId: string): boolean {
    const changed = this.database.prepare(`
      UPDATE execution_attempts SET status='running', error_message=NULL, updated_at=?
      WHERE attempt_id=? AND mode='agent' AND status='queued'
    `).run(new Date().toISOString(), attemptId);
    return changed.changes === 1;
  }

  /** Атомарно отменяет попытку, только если она всё ещё ожидает запуска. */
  public cancelQueuedExecutionAttempt(attemptId: string): boolean {
    const changed = this.database.prepare(`
      UPDATE execution_attempts SET status='cancelled', error_message=NULL, updated_at=?
      WHERE attempt_id=? AND status='queued'
    `).run(new Date().toISOString(), attemptId);
    return changed.changes === 1;
  }

  /** Возвращает пути растровых файлов, на которые ссылаются принятые результаты. */
  public listAcceptedExecutionAssetPaths(dataDirectory?: string): Set<string> {
    const rows = this.database.prepare("SELECT attempt_id, result_json FROM execution_attempts WHERE status='succeeded'").all() as unknown as ExecutionResultRow[];
    const paths = new Set<string>();
    for (const row of rows) {
      if (!row.result_json) continue;
      try {
        const result = JSON.parse(row.result_json) as AcceptedExecutionResult;
        for (const asset of [...(result.assets ?? []), ...(result.sourceAssets ?? [])]) {
          if (typeof asset.path !== "string") continue;
          let storedPath = asset.path;
          if (
            dataDirectory && typeof asset.filename === "string" && asset.filename.length > 0
            && !asset.filename.includes("/") && !asset.filename.includes("\\")
          ) {
            const currentRoot = resolve(dataDirectory);
            const resolvedPath = resolve(asset.path);
            const pathFromRoot = relative(currentRoot, resolvedPath);
            if (pathFromRoot === ".." || pathFromRoot.startsWith(`..${sep}`) || isAbsolute(pathFromRoot)) {
              storedPath = resolve(currentRoot, "results", row.attempt_id, asset.filename);
            }
          }
          paths.add(storedPath);
        }
      } catch { /* Повреждённая запись не должна мешать запуску; такая запись сверяется отдельно. */ }
    }
    return paths;
  }

  /** Сохраняет безопасный отказ внешнего агента только для незавершённой попытки. */
  public failExecutionAttempt(attemptId: string, errorMessage: string): boolean {
    const safeMessage = errorMessage.trim().slice(0, 2000).replace(/(?:sk|sess|rk)-[A-Za-z0-9_-]{8,}/gu, "[секрет скрыт]");
    if (!safeMessage) return false;
    const changed = this.database.prepare(`
      UPDATE execution_attempts SET status='failed', error_message=?, updated_at=?
      WHERE attempt_id=? AND status IN ('queued','running')
    `).run(safeMessage, new Date().toISOString(), attemptId);
    return changed.changes === 1;
  }

  /**
   * Атомарно принимает один результат для попытки.
   * @param attemptId Идентификатор попытки.
   * @param responseSha256 Хэш канонических байтов конверта ответа.
   * @param result Валидированный ответ или локальные метаданные ассетов.
   * @returns Сохранённый результат; одинаковый импорт повторно возвращает его.
   * @throws Ошибка при другом ответе для уже завершённой попытки.
   */
  public acceptExecutionResult(attemptId: string, responseSha256: string, result: unknown): ExecutionAttempt {
    this.database.exec("BEGIN IMMEDIATE");
    try {
      const current = this.getExecutionAttempt(attemptId);
      if (!current) throw new Error("Попытка не найдена");
      if (current.status === "cancelled" || current.status === "failed") throw new Error(`Нельзя принять ответ для попытки со статусом ${current.status}`);
      if (current.status === "succeeded") {
        if (current.responseSha256 !== responseSha256) throw new Error("Для этой попытки уже принят другой ответ");
        this.database.exec("COMMIT");
        return current;
      }
      this.database.prepare(`UPDATE execution_attempts SET status='succeeded', response_sha256=?, result_json=?,
        error_message=NULL, updated_at=? WHERE attempt_id=?`).run(
        responseSha256, JSON.stringify(result), new Date().toISOString(), attemptId,
      );
      const accepted = this.getExecutionAttempt(attemptId);
      if (!accepted) throw new Error("Не удалось прочитать сохранённый результат");
      this.database.exec("COMMIT");
      return accepted;
    } catch (error) {
      this.database.exec("ROLLBACK");
      throw error;
    }
  }

  /**
   * Добавляет производную версию ассета после локальной направленной правки.
   * @param attemptId ID принятой попытки с исходным SVG.
   * @param parentFilename Имя проверенного исходного SVG.
   * @param parentSha256 SHA-256 исходных байтов.
   * @param derivedAsset Метаданные сохранённой производной версии.
   * @returns Попытка с обновлённым списком связанных файлов.
   * @throws Ошибка, если исходник не совпадает с принятым результатом или попытка не завершена.
   */
  public appendDerivedExecutionAsset(
    attemptId: string,
    parentFilename: string,
    parentSha256: string,
    derivedAsset: Record<string, unknown>,
  ): ExecutionAttempt {
    this.database.exec("BEGIN IMMEDIATE");
    try {
      const current = this.getExecutionAttempt(attemptId);
      if (!current || current.status !== "succeeded") throw new Error("Производную версию можно добавить только к принятой попытке");
      const result = current.result && typeof current.result === "object" ? current.result as Record<string, unknown> : {};
      const assets = Array.isArray(result.assets) ? result.assets as Array<Record<string, unknown>> : [];
      const parent = assets.find(
        /** Сверяет исходный SVG с байтами принятой попытки. */
        (asset) => asset.filename === parentFilename && asset.sha256 === parentSha256 && asset.mimeType === "image/svg+xml",
      );
      if (!parent) throw new Error("Исходный SVG не совпадает с принятым результатом");
      if (assets.some(
        /** Не допускает повторное использование имени производного файла. */
        (asset) => asset.filename === derivedAsset.filename,
      )) throw new Error("Производная версия с таким именем уже существует");
      const nextResult = { ...result, assets: [...assets, derivedAsset] };
      this.database.prepare("UPDATE execution_attempts SET result_json=?, updated_at=? WHERE attempt_id=? AND status='succeeded'").run(
        JSON.stringify(nextResult), new Date().toISOString(), attemptId,
      );
      const updated = this.getExecutionAttempt(attemptId);
      if (!updated) throw new Error("Не удалось прочитать обновлённый результат");
      this.database.exec("COMMIT");
      return updated;
    } catch (error) {
      this.database.exec("ROLLBACK");
      throw error;
    }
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

  /** Преобразует строку SQLite в типизированную попытку исполнения. */
  private executionAttemptFromRow(row: Record<string, unknown>): ExecutionAttempt {
    return {
      attemptId: String(row.attempt_id), jobId: String(row.job_id), status: row.status as ExecutionStatus,
      mode: row.mode as "agent" | "openai", manifest: JSON.parse(String(row.manifest_json)) as unknown,
      requestSha256: String(row.request_sha256),
      ...(row.provider_response_id ? { providerResponseId: String(row.provider_response_id) } : {}),
      ...(row.response_sha256 ? { responseSha256: String(row.response_sha256) } : {}),
      ...(row.result_json ? { result: JSON.parse(String(row.result_json)) as unknown } : {}),
      ...(row.error_message ? { errorMessage: String(row.error_message) } : {}),
      createdAt: String(row.created_at), updatedAt: String(row.updated_at),
    };
  }
}

/** Состояния сохраняемой попытки исполнения. */
export type ExecutionStatus = "queued" | "running" | "succeeded" | "failed" | "cancelled" | "needs-reconciliation";

/** Сохранённая попытка модели или внешнего агента. */
export interface ExecutionAttempt {
  /** Стабильный идентификатор попытки. */
  attemptId: string;
  /** Идентификатор родительского задания. */
  jobId: string;
  /** Текущий статус выполнения. */
  status: ExecutionStatus;
  /** Канал выполнения. */
  mode: "agent" | "openai";
  /** Неизменяемый проверяемый пакет исполнения. */
  manifest: unknown;
  /** SHA-256 запроса, зафиксированный до отправки. */
  requestSha256: string;
  /** ID ответа у внешнего провайдера, если получен. */
  providerResponseId?: string;
  /** SHA-256 принятого ответа. */
  responseSha256?: string;
  /** Валидированный результат или метаданные локального ассета. */
  result?: unknown;
  /** Безопасная диагностическая ошибка без учётных данных. */
  errorMessage?: string;
  /** Время создания попытки. */
  createdAt: string;
  /** Время последнего изменения состояния. */
  updatedAt: string;
}
