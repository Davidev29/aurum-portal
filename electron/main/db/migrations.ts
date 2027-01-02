export interface Migration {
  version: number
  name: string
  sql: string
}

export const MIGRATIONS: Migration[] = [
  {
    version: 1,
    name: 'initial_schema',
    sql: `
CREATE TABLE IF NOT EXISTS clients (
  id TEXT PRIMARY KEY NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('PF', 'PJ')),
  name TEXT NOT NULL,
  document TEXT NOT NULL,
  email TEXT,
  phone TEXT,
  notes TEXT,
  tags_json TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived')),
  consent_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS clients_document_unique ON clients(document);
CREATE INDEX IF NOT EXISTS clients_name_idx ON clients(name);
CREATE INDEX IF NOT EXISTS clients_status_idx ON clients(status);

CREATE TABLE IF NOT EXISTS certificates (
  id TEXT PRIMARY KEY NOT NULL,
  client_id TEXT REFERENCES clients(id) ON DELETE SET NULL,
  label TEXT NOT NULL,
  holder_name TEXT NOT NULL,
  document TEXT,
  document_type TEXT NOT NULL CHECK (document_type IN ('CPF', 'CNPJ', 'OTHER')),
  subject_dn TEXT NOT NULL,
  issuer_dn TEXT NOT NULL,
  serial_hex TEXT NOT NULL,
  thumbprint_sha1 TEXT NOT NULL,
  thumbprint_sha256 TEXT NOT NULL,
  valid_from TEXT NOT NULL,
  valid_to TEXT NOT NULL,
  source TEXT NOT NULL CHECK (source IN ('pfx', 'windows')),
  pfx_enc TEXT,
  pfx_password_enc TEXT,
  installed INTEGER NOT NULL DEFAULT 0,
  installed_at TEXT,
  last_seen_at TEXT,
  chain_status TEXT,
  status_override TEXT,
  last_used_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS certificates_thumbprint_sha256_unique ON certificates(thumbprint_sha256);
CREATE INDEX IF NOT EXISTS certificates_client_idx ON certificates(client_id);
CREATE INDEX IF NOT EXISTS certificates_valid_to_idx ON certificates(valid_to);

CREATE TABLE IF NOT EXISTS certificate_clients (
  certificate_id TEXT NOT NULL REFERENCES certificates(id) ON DELETE CASCADE,
  client_id TEXT NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  consent_at TEXT,
  created_at TEXT NOT NULL,
  PRIMARY KEY (certificate_id, client_id)
);
CREATE INDEX IF NOT EXISTS certificate_clients_client_idx ON certificate_clients(client_id);

CREATE TABLE IF NOT EXISTS services (
  id TEXT PRIMARY KEY NOT NULL,
  slug TEXT NOT NULL,
  name TEXT NOT NULL,
  category TEXT NOT NULL,
  base_url TEXT NOT NULL,
  allowed_domains_json TEXT NOT NULL,
  auth_methods_json TEXT NOT NULL,
  default_auth TEXT NOT NULL CHECK (default_auth IN ('certificate', 'password')),
  logo_path TEXT,
  notes TEXT,
  is_builtin INTEGER NOT NULL DEFAULT 0,
  enabled INTEGER NOT NULL DEFAULT 1,
  favorite INTEGER NOT NULL DEFAULT 0,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS services_slug_unique ON services(slug);
CREATE INDEX IF NOT EXISTS services_category_idx ON services(category);

CREATE TABLE IF NOT EXISTS credentials (
  id TEXT PRIMARY KEY NOT NULL,
  client_id TEXT NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  service_id TEXT NOT NULL REFERENCES services(id) ON DELETE CASCADE,
  label TEXT NOT NULL,
  username TEXT NOT NULL,
  username_type TEXT NOT NULL CHECK (username_type IN ('cpf', 'cnpj', 'email', 'other')),
  password_enc TEXT NOT NULL,
  password_fingerprint TEXT NOT NULL,
  notes TEXT,
  is_default INTEGER NOT NULL DEFAULT 0,
  last_used_at TEXT,
  password_changed_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS credentials_client_service_idx ON credentials(client_id, service_id);
CREATE INDEX IF NOT EXISTS credentials_fingerprint_idx ON credentials(password_fingerprint);

CREATE TABLE IF NOT EXISTS recipes (
  id TEXT PRIMARY KEY NOT NULL,
  service_id TEXT NOT NULL REFERENCES services(id) ON DELETE CASCADE,
  version INTEGER NOT NULL DEFAULT 1,
  definition_json TEXT NOT NULL,
  auto_submit INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'verified', 'broken', 'disabled')),
  last_verified_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS recipes_service_unique ON recipes(service_id);

CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY NOT NULL,
  client_id TEXT NOT NULL REFERENCES clients(id) ON DELETE RESTRICT,
  certificate_id TEXT REFERENCES certificates(id) ON DELETE SET NULL,
  service_id TEXT NOT NULL REFERENCES services(id) ON DELETE RESTRICT,
  credential_id TEXT REFERENCES credentials(id) ON DELETE SET NULL,
  auth_method TEXT NOT NULL CHECK (auth_method IN ('certificate', 'password')),
  partition TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'opening' CHECK (status IN ('opening', 'awaiting_login', 'authenticated', 'manual', 'error', 'closed')),
  opened_at TEXT NOT NULL,
  closed_at TEXT,
  last_error TEXT
);
CREATE INDEX IF NOT EXISTS sessions_client_idx ON sessions(client_id);
CREATE INDEX IF NOT EXISTS sessions_opened_idx ON sessions(opened_at);

CREATE TABLE IF NOT EXISTS audit_events (
  id TEXT PRIMARY KEY NOT NULL,
  type TEXT NOT NULL,
  entity TEXT NOT NULL,
  entity_id TEXT,
  metadata_json TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS audit_events_created_idx ON audit_events(created_at);
CREATE INDEX IF NOT EXISTS audit_events_type_idx ON audit_events(type);
CREATE INDEX IF NOT EXISTS audit_events_entity_idx ON audit_events(entity, entity_id);

CREATE TRIGGER IF NOT EXISTS audit_events_no_update
BEFORE UPDATE ON audit_events
BEGIN
  SELECT RAISE(ABORT, 'audit_events e append-only');
END;

CREATE TRIGGER IF NOT EXISTS audit_events_no_delete
BEFORE DELETE ON audit_events
BEGIN
  SELECT RAISE(ABORT, 'audit_events e append-only');
END;

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY NOT NULL,
  value_json TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
`,
  },
  {
    version: 2,
    name: 'credential_fields',
    sql: `ALTER TABLE credentials ADD COLUMN fields_json TEXT;`,
  },
  {
    version: 3,
    name: 'client_notes',
    sql: `
CREATE TABLE IF NOT EXISTS client_notes (
  id TEXT PRIMARY KEY NOT NULL,
  client_id TEXT NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  text TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS client_notes_client_idx ON client_notes(client_id);
INSERT INTO client_notes (id, client_id, text, created_at, updated_at)
  SELECT lower(hex(randomblob(4))) || '-' || lower(hex(randomblob(2))) || '-4' || substr(lower(hex(randomblob(2))),2) || '-' || substr('89ab',1+ (abs(random()) %4),1) || substr(lower(hex(randomblob(2))),2) || '-' || lower(hex(randomblob(6))), id, notes, created_at, updated_at FROM clients WHERE notes IS NOT NULL AND trim(notes) != '';
`,
  },
  {
    version: 4,
    name: 'client_honorarios',
    sql: `ALTER TABLE clients ADD COLUMN honorarios_cents INTEGER;`,
  },
  {
    version: 5,
    name: 'obligations',
    sql: `
CREATE TABLE IF NOT EXISTS departments (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  description TEXT,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS departments_name_unique ON departments(name COLLATE NOCASE);
CREATE INDEX IF NOT EXISTS departments_active_idx ON departments(active);

CREATE TABLE IF NOT EXISTS obligations (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  sigla TEXT NOT NULL,
  description TEXT,
  department_id TEXT NOT NULL REFERENCES departments(id) ON DELETE RESTRICT,
  recurrence TEXT NOT NULL CHECK (recurrence IN ('mensal', 'bimestral', 'trimestral', 'semestral', 'anual', 'eventual')),
  due_rule TEXT CHECK (due_rule IN ('dia_fixo', 'dia_util')),
  dia_fixo INTEGER CHECK (dia_fixo IS NULL OR (dia_fixo BETWEEN 1 AND 31)),
  dia_util INTEGER CHECK (dia_util IS NULL OR (dia_util BETWEEN 1 AND 15)),
  mes_referencia INTEGER CHECK (mes_referencia IS NULL OR (mes_referencia BETWEEN 1 AND 12)),
  antecedencia_notificacao_dias INTEGER NOT NULL DEFAULT 7 CHECK (antecedencia_notificacao_dias BETWEEN 0 AND 90),
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS obligations_department_sigla_unique ON obligations(department_id, sigla COLLATE NOCASE);
CREATE INDEX IF NOT EXISTS obligations_department_idx ON obligations(department_id);
CREATE INDEX IF NOT EXISTS obligations_active_idx ON obligations(active);

CREATE TABLE IF NOT EXISTS obligation_groups (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  description TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS obligation_groups_name_unique ON obligation_groups(name COLLATE NOCASE);

CREATE TABLE IF NOT EXISTS obligation_group_items (
  group_id TEXT NOT NULL REFERENCES obligation_groups(id) ON DELETE CASCADE,
  obligation_id TEXT NOT NULL REFERENCES obligations(id) ON DELETE CASCADE,
  PRIMARY KEY (group_id, obligation_id)
);
CREATE INDEX IF NOT EXISTS obligation_group_items_obligation_idx ON obligation_group_items(obligation_id);

CREATE TABLE IF NOT EXISTS client_obligations (
  id TEXT PRIMARY KEY NOT NULL,
  client_id TEXT NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  obligation_id TEXT NOT NULL REFERENCES obligations(id) ON DELETE CASCADE,
  data_inicio TEXT NOT NULL,
  data_fim TEXT,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS client_obligations_unique ON client_obligations(client_id, obligation_id);
CREATE INDEX IF NOT EXISTS client_obligations_obligation_idx ON client_obligations(obligation_id);
CREATE INDEX IF NOT EXISTS client_obligations_active_idx ON client_obligations(active);

CREATE TABLE IF NOT EXISTS notifications (
  id TEXT PRIMARY KEY NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('obligation.due')),
  title TEXT NOT NULL,
  message TEXT NOT NULL,
  obligation_id TEXT REFERENCES obligations(id) ON DELETE SET NULL,
  client_id TEXT REFERENCES clients(id) ON DELETE CASCADE,
  due_date TEXT,
  read INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS notifications_read_idx ON notifications(read);
CREATE INDEX IF NOT EXISTS notifications_created_idx ON notifications(created_at);
CREATE INDEX IF NOT EXISTS notifications_dedupe_idx ON notifications(type, obligation_id, client_id, due_date);

CREATE TABLE IF NOT EXISTS extra_holidays (
  id TEXT PRIMARY KEY NOT NULL,
  date TEXT NOT NULL,
  name TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS extra_holidays_date_unique ON extra_holidays(date);
`,
  },
  {
    version: 6,
    name: 'obligation_deliveries',
    sql: `
CREATE TABLE IF NOT EXISTS obligation_deliveries (
  id TEXT PRIMARY KEY NOT NULL,
  client_id TEXT NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  obligation_id TEXT NOT NULL REFERENCES obligations(id) ON DELETE CASCADE,
  due_date TEXT NOT NULL,
  completed_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS obligation_deliveries_unique ON obligation_deliveries(client_id, obligation_id, due_date);
CREATE INDEX IF NOT EXISTS obligation_deliveries_due_idx ON obligation_deliveries(due_date);
`,
  },
  {
    version: 7,
    name: 'extra_holidays_presentation',
    sql: `
ALTER TABLE extra_holidays ADD COLUMN icon TEXT;
ALTER TABLE extra_holidays ADD COLUMN color TEXT;
`,
  },
  {
    version: 9,
    name: 'remove_speedgov_builtin_services',
    sql: `
-- Remove os 10 portais municipais SpeedGov embutidos (decisão de produto:
-- portais de prefeitura passam a ser cadastrados pelo operador, um a um, como
-- sites personalizados). Apaga também dependências históricas (sessões com
-- ON DELETE RESTRICT precisam vir primeiro; credenciais e receitas caem em
-- cascata com o serviço, mas são apagadas explicitamente para clareza).
DELETE FROM sessions
WHERE service_id IN (
  'builtin-speedgov-tiangua',
  'builtin-speedgov-juazeiro-do-norte',
  'builtin-speedgov-taua',
  'builtin-speedgov-itarema',
  'builtin-speedgov-pindoretama',
  'builtin-speedgov-limoeiro-do-norte',
  'builtin-speedgov-sobral',
  'builtin-speedgov-crateus',
  'builtin-speedgov-icapui',
  'builtin-speedgov-paracuru'
);
DELETE FROM recipes
WHERE service_id IN (
  'builtin-speedgov-tiangua',
  'builtin-speedgov-juazeiro-do-norte',
  'builtin-speedgov-taua',
  'builtin-speedgov-itarema',
  'builtin-speedgov-pindoretama',
  'builtin-speedgov-limoeiro-do-norte',
  'builtin-speedgov-sobral',
  'builtin-speedgov-crateus',
  'builtin-speedgov-icapui',
  'builtin-speedgov-paracuru'
);
DELETE FROM credentials
WHERE service_id IN (
  'builtin-speedgov-tiangua',
  'builtin-speedgov-juazeiro-do-norte',
  'builtin-speedgov-taua',
  'builtin-speedgov-itarema',
  'builtin-speedgov-pindoretama',
  'builtin-speedgov-limoeiro-do-norte',
  'builtin-speedgov-sobral',
  'builtin-speedgov-crateus',
  'builtin-speedgov-icapui',
  'builtin-speedgov-paracuru'
);
DELETE FROM services
WHERE id IN (
  'builtin-speedgov-tiangua',
  'builtin-speedgov-juazeiro-do-norte',
  'builtin-speedgov-taua',
  'builtin-speedgov-itarema',
  'builtin-speedgov-pindoretama',
  'builtin-speedgov-limoeiro-do-norte',
  'builtin-speedgov-sobral',
  'builtin-speedgov-crateus',
  'builtin-speedgov-icapui',
  'builtin-speedgov-paracuru'
);
`,
  },
  {
    version: 10,
    name: 'remove_robot_knowledge_graph_tables',
    sql: `
-- A feature "robot knowledge graph" (tabelas kg_nodes/kg_edges, migração v8)
-- foi removida do código a pedido do dono; as tabelas ficaram órfãs no
-- banco vivo. Remove o resíduo de forma irreversível e definitiva.
DROP TABLE IF EXISTS kg_edges;
DROP TABLE IF EXISTS kg_nodes;
`,
  },
  {
    version: 11,
    name: 'notifications_dedupe_unique',
    sql: `
-- Deduplica avisos de vencimento exatos (mantém a inserção mais antiga)
-- e transforma o índice de deduplicação em único: sem índice único, o
-- agendador pode inserir o mesmo aviso duas vezes na mesma corrida.
DELETE FROM notifications
WHERE obligation_id IS NOT NULL
  AND rowid NOT IN (
    SELECT MIN(rowid) FROM notifications
    WHERE obligation_id IS NOT NULL
    GROUP BY type, obligation_id, client_id, due_date
  );
DROP INDEX IF EXISTS notifications_dedupe_idx;
CREATE UNIQUE INDEX IF NOT EXISTS notifications_dedupe_unique
  ON notifications(type, obligation_id, client_id, due_date)
  WHERE obligation_id IS NOT NULL;
`,
  },
  {
    version: 12,
    name: 'document_files_automation',
    sql: `
-- Módulo Arquivos e Automação Documental (ADR 0009). Tudo IF NOT EXISTS:
-- compatível com bancos já migrados até a v11. NENHUM ALTER/DROP em tabela
-- existente: audit_events mantém os triggers RAISE(ABORT) intactos.
CREATE TABLE IF NOT EXISTS document_templates (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  service_id TEXT REFERENCES services(id) ON DELETE SET NULL,
  anchors_json TEXT NOT NULL,
  layout_signature TEXT NOT NULL,
  regime TEXT NOT NULL DEFAULT 'generic',
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS doc_templates_name_version_unique ON document_templates(name, version);
CREATE INDEX IF NOT EXISTS doc_templates_service_idx ON document_templates(service_id);

CREATE TABLE IF NOT EXISTS document_template_clients (
  template_id TEXT NOT NULL REFERENCES document_templates(id) ON DELETE CASCADE,
  client_id TEXT NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  PRIMARY KEY (template_id, client_id)
);
CREATE INDEX IF NOT EXISTS doc_template_clients_client_idx ON document_template_clients(client_id);

CREATE TABLE IF NOT EXISTS document_jobs (
  id TEXT PRIMARY KEY NOT NULL,
  idempotency_key TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('extract', 'archive', 'replicate')),
  client_id TEXT,
  obligation_id TEXT,
  template_id TEXT,
  source_path TEXT NOT NULL,
  sha256 TEXT,
  status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'done', 'failed', 'dead')),
  attempts INTEGER NOT NULL DEFAULT 0,
  lease_until TEXT,
  last_error_code TEXT,
  preview_json TEXT,
  created_at TEXT NOT NULL,
  finished_at TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS doc_jobs_idempotency_unique ON document_jobs(idempotency_key);
CREATE INDEX IF NOT EXISTS doc_jobs_status_lease_idx ON document_jobs(status, lease_until);

CREATE TABLE IF NOT EXISTS document_files (
  id TEXT PRIMARY KEY NOT NULL,
  client_id TEXT NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  obligation_id TEXT REFERENCES obligations(id) ON DELETE SET NULL,
  template_id TEXT REFERENCES document_templates(id) ON DELETE SET NULL,
  job_id TEXT REFERENCES document_jobs(id) ON DELETE SET NULL,
  relative_path TEXT NOT NULL,
  stored_name TEXT NOT NULL,
  competence TEXT,
  document_type TEXT,
  protocolo TEXT,
  protocol_status TEXT NOT NULL DEFAULT 'none' CHECK (protocol_status IN ('none', 'pending', 'registered', 'superseded', 'complemented')),
  protocol_decision TEXT CHECK (protocol_decision IN ('replace', 'complement', 'keep')),
  parent_file_id TEXT REFERENCES document_files(id) ON DELETE SET NULL,
  delivery_id TEXT REFERENCES obligation_deliveries(id) ON DELETE SET NULL,
  attention_reason TEXT CHECK (attention_reason IN ('no-template', 'template-mismatch', 'ambiguous-competence', 'missing-competence', 'invalid-month', 'low-confidence', 'protocol-missing', 'protocol-exists', 'duplicate', 'encrypted', 'corrupt')),
  auto_protocol_eligible INTEGER NOT NULL DEFAULT 0,
  review_status TEXT NOT NULL DEFAULT 'pending' CHECK (review_status IN ('pending', 'confirmed', 'rejected', 'direct')),
  reviewed_by TEXT,
  reviewed_at TEXT,
  confidence INTEGER CHECK (confidence IS NULL OR (confidence BETWEEN 0 AND 100)),
  size_bytes INTEGER,
  sha256 TEXT,
  status TEXT NOT NULL DEFAULT 'staged' CHECK (status IN ('staged', 'archived', 'quarantined', 'deleted')),
  archived_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS doc_files_dest_unique ON document_files(client_id, obligation_id, competence, stored_name);
CREATE INDEX IF NOT EXISTS doc_files_client_status_idx ON document_files(client_id, status);
CREATE INDEX IF NOT EXISTS doc_files_sha_idx ON document_files(sha256);
CREATE INDEX IF NOT EXISTS doc_files_obligation_panel_idx ON document_files(client_id, obligation_id, competence, protocol_status);

CREATE TABLE IF NOT EXISTS audit_event_meta (
  event_id TEXT PRIMARY KEY NOT NULL REFERENCES audit_events(id) ON DELETE CASCADE,
  actor_id TEXT,
  actor_type TEXT NOT NULL CHECK (actor_type IN ('operator', 'system')),
  mandate_id TEXT,
  outcome TEXT NOT NULL CHECK (outcome IN ('success', 'failure', 'denied')),
  correlation_id TEXT NOT NULL,
  session_id TEXT,
  resource TEXT,
  error_code TEXT,
  duration_ms INTEGER
);

-- Sem FK: a linha genesis (seq 0) não tem evento correspondente em
-- audit_events. Assim o módulo NÃO altera contagens/listagens existentes
-- enquanto a feature flag estiver desligada; verifyChain valida o sentinela
-- por constante canônica. Linhas seguintes são sempre acompanhadas de
-- evento + meta gravados na mesma transação.
CREATE TABLE IF NOT EXISTS audit_chain (
  event_id TEXT PRIMARY KEY NOT NULL,
  seq INTEGER NOT NULL,
  hash_prev TEXT,
  hash TEXT NOT NULL,
  ntp_offset_ms INTEGER
);
CREATE UNIQUE INDEX IF NOT EXISTS audit_chain_seq_unique ON audit_chain(seq);

-- BACKFILL: um único sentinela marca o início da cadeia. O hash canônico é
-- calculado por computeAuditHash em electron/main/files/audit.ts.
INSERT OR IGNORE INTO audit_chain (event_id, seq, hash_prev, hash, ntp_offset_ms)
  VALUES ('audit-chain-bootstrap-v12', 0, NULL, 'ccbd9e4636b8febd5a98375ea380abdd0b5f6e6e6bb5f559706d2a71344ca662', NULL);
`,
  },
  {
    version: 13,
    name: 'mandates_and_auto_protocol',
    sql: `
-- Decisão do dono (28/nov/2026): mandate_id e auto-protocol são por par
-- cliente/obligação. Tudo IF NOT EXISTS, sem ALTER/DROP em tabela existente.
CREATE TABLE IF NOT EXISTS document_mandates (
  id TEXT PRIMARY KEY NOT NULL,
  client_id TEXT NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  obligation_id TEXT NOT NULL REFERENCES obligations(id) ON DELETE CASCADE,
  mandate_id TEXT NOT NULL,
  finalidade TEXT,
  consent_at TEXT,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS document_mandates_pair_unique
  ON document_mandates(client_id, obligation_id);
CREATE INDEX IF NOT EXISTS document_mandates_client_idx
  ON document_mandates(client_id);

CREATE TABLE IF NOT EXISTS document_auto_protocol (
  client_id TEXT NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  obligation_id TEXT NOT NULL REFERENCES obligations(id) ON DELETE CASCADE,
  enabled INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (client_id, obligation_id)
);
`,
  },
  {
    version: 14,
    name: 'client_partners',
    sql: `
-- Sócio PF de uma empresa PJ. Tabela aditiva, sem ALTER em tabelas existentes.
-- O cliente PF permanece em 'clients' (para fingerprints, certificados e
-- auditoria), mas sai da listagem principal enquanto estiver aqui dentro.
CREATE TABLE IF NOT EXISTS client_partners (
  id TEXT PRIMARY KEY NOT NULL,
  company_id TEXT NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  partner_id TEXT NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  certificate_id TEXT REFERENCES certificates(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS client_partners_company_partner_unique
  ON client_partners(company_id, partner_id);
CREATE UNIQUE INDEX IF NOT EXISTS client_partners_partner_unique
  ON client_partners(partner_id);
CREATE INDEX IF NOT EXISTS client_partners_company_idx
  ON client_partners(company_id);
CREATE INDEX IF NOT EXISTS client_partners_certificate_idx
  ON client_partners(certificate_id);
`,
  },
  {
    version: 15,
    name: 'generated_artifacts',
    sql: `
-- Saídas geradas (PDF timbrado, CSV/JSON) rastreáveis pelo código PV na
-- auditoria. Tabela aditiva: nenhum ALTER em tabela existente. O caminho é
-- sempre relativo à raiz do módulo Arquivos (ou ao diretório local de fallback).
CREATE TABLE IF NOT EXISTS generated_artifacts (
  id TEXT PRIMARY KEY NOT NULL,
  tracking_code TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('pdf', 'csv', 'json')),
  title TEXT NOT NULL,
  file_name TEXT NOT NULL,
  relative_path TEXT NOT NULL,
  storage TEXT NOT NULL CHECK (storage IN ('files', 'local')),
  sha256 TEXT NOT NULL,
  size_bytes INTEGER NOT NULL,
  client_id TEXT REFERENCES clients(id) ON DELETE SET NULL,
  source TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS generated_artifacts_code_unique
  ON generated_artifacts(tracking_code);
CREATE INDEX IF NOT EXISTS generated_artifacts_created_idx
  ON generated_artifacts(created_at);
CREATE INDEX IF NOT EXISTS generated_artifacts_kind_idx
  ON generated_artifacts(kind);
CREATE INDEX IF NOT EXISTS generated_artifacts_client_idx
  ON generated_artifacts(client_id);
`,
  },
  {
    version: 16,
    name: 'client_folders',
    sql: `
-- Mapeamento cliente → pasta semeada no raiz do módulo Arquivos. A tabela é
-- aditiva: nenhum dado existente é alterado. A coluna source_name guarda a
-- razão social de origem, usada para detectar renomeação na sincronização.
CREATE TABLE IF NOT EXISTS client_folders (
  client_id TEXT PRIMARY KEY NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  relative_path TEXT NOT NULL,
  source_name TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS client_folders_path_idx
  ON client_folders(relative_path);
`,
  },
  {
    version: 17,
    name: 'document_templates_obligation',
    sql: `
-- Robô global: molde vinculado a UMA obrigação (vale para todos os clientes).
-- Aditiva: só ADD COLUMN + índice; moldes antigos ficam com NULL (sem vínculo).
ALTER TABLE document_templates ADD COLUMN obligation_id TEXT REFERENCES obligations(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS doc_templates_obligation_idx ON document_templates(obligation_id);
`,
  },
  {
    version: 18,
    name: 'document_template_visual_source_and_archive',
    sql: `
-- Visual do molde fica no diretório oculto .robot-templates dentro do files root.
-- active=false arquiva sem quebrar referências históricas de arquivos/jobs.
ALTER TABLE document_templates ADD COLUMN active INTEGER NOT NULL DEFAULT 1;
ALTER TABLE document_templates ADD COLUMN visual_source_path TEXT;
ALTER TABLE document_templates ADD COLUMN visual_source_name TEXT;
DROP INDEX IF EXISTS doc_templates_name_version_unique;
CREATE UNIQUE INDEX IF NOT EXISTS doc_templates_name_version_unique
  ON document_templates(name, version) WHERE active = 1;
CREATE INDEX IF NOT EXISTS doc_templates_active_idx ON document_templates(active);
`,
  },
  {
    version: 19,
    name: 'document_files_manual_classification',
    sql: `
ALTER TABLE document_files ADD COLUMN manual_data_json TEXT;
`,
  },
  {
    version: 20,
    name: 'protocol_records',
    sql: `
-- Tabela específica de protocolos: 1 linha por arquivo protocolado, com o
-- local final (canônico ou pendente). Aditiva: nada existente é alterado.
CREATE TABLE IF NOT EXISTS protocol_records (
  id TEXT PRIMARY KEY NOT NULL,
  file_id TEXT NOT NULL UNIQUE REFERENCES document_files(id) ON DELETE CASCADE,
  client_id TEXT NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  obligation_id TEXT REFERENCES obligations(id) ON DELETE SET NULL,
  competence TEXT,
  due_date TEXT,
  delivery_id TEXT REFERENCES obligation_deliveries(id) ON DELETE SET NULL,
  relative_path TEXT NOT NULL,
  stored_name TEXT NOT NULL,
  sha256 TEXT,
  origin TEXT NOT NULL DEFAULT 'conference' CHECK (origin IN ('conference','panel','batch','worker')),
  canonicalized INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS protocol_records_client_idx ON protocol_records(client_id);
CREATE INDEX IF NOT EXISTS protocol_records_competence_idx ON protocol_records(competence);
`,
  },
  {
    version: 23,
    name: 'nfse_tax_settings',
    sql: `
-- Alíquotas e regime ficam separados do perfil de serviço.
CREATE TABLE IF NOT EXISTS nfse_tax_settings (
  id TEXT PRIMARY KEY NOT NULL,
  client_id TEXT NOT NULL UNIQUE REFERENCES clients(id) ON DELETE CASCADE,
  regime_tributario TEXT NOT NULL DEFAULT 'simples_nacional',
  iss_aliquota TEXT,
  simples_anexo TEXT,
  simples_faixa TEXT,
  simples_aliquota TEXT,
  simples_parcela_deducao TEXT,
  simples_fator_r TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS nfse_tax_settings_client_idx ON nfse_tax_settings(client_id);
`,
  },
  {
    version: 22,
    name: 'nfse_collected_notes_and_status',
    sql: `
-- Notas fiscais recebidas pelo cliente como tomador (coleta).
CREATE TABLE IF NOT EXISTS nfse_collected_notes (
  id TEXT PRIMARY KEY NOT NULL,
  client_id TEXT NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  chave_acesso TEXT NOT NULL,
  numero TEXT,
  competencia TEXT,
  emitente_nome TEXT,
  emitente_documento TEXT,
  valor_centavos INTEGER,
  situacao TEXT NOT NULL DEFAULT 'coletada',
  xml_relative_path TEXT,
  pdf_relative_path TEXT,
  xml_sha256 TEXT,
  pdf_sha256 TEXT,
  origem TEXT NOT NULL DEFAULT 'import',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS nfse_collected_notes_client_chave_unique
  ON nfse_collected_notes(client_id, chave_acesso);
CREATE INDEX IF NOT EXISTS nfse_collected_notes_client_idx ON nfse_collected_notes(client_id);
CREATE INDEX IF NOT EXISTS nfse_collected_notes_competencia_idx
  ON nfse_collected_notes(competencia);

-- Última consulta de status no portal (worker em tempo real).
ALTER TABLE nfse_notes ADD COLUMN ultima_verificacao TEXT;
ALTER TABLE nfse_notes ADD COLUMN situacao_evento TEXT;
`,
  },
  {
    version: 21,
    name: 'nfse_core',
    sql: `
ALTER TABLE clients ADD COLUMN nfse_emission_enabled INTEGER NOT NULL DEFAULT 0;
ALTER TABLE clients ADD COLUMN nfse_enabled_at TEXT;
ALTER TABLE clients ADD COLUMN nfse_enabled_by TEXT;
ALTER TABLE clients ADD COLUMN nfse_enabled_reason TEXT;
ALTER TABLE clients ADD COLUMN nfse_enabled_approved_by TEXT;

CREATE TABLE IF NOT EXISTS nfse_tomadores (
  id TEXT PRIMARY KEY NOT NULL,
  client_id TEXT NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  document TEXT NOT NULL,
  name TEXT NOT NULL,
  email TEXT,
  address_json TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS nfse_tomadores_client_document_unique ON nfse_tomadores(client_id, document);
CREATE INDEX IF NOT EXISTS nfse_tomadores_client_idx ON nfse_tomadores(client_id);

CREATE TABLE IF NOT EXISTS nfse_service_profiles (
  id TEXT PRIMARY KEY NOT NULL,
  client_id TEXT NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  slug TEXT NOT NULL,
  name TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS nfse_service_profiles_client_slug_unique ON nfse_service_profiles(client_id, slug);
CREATE INDEX IF NOT EXISTS nfse_service_profiles_client_idx ON nfse_service_profiles(client_id);

CREATE TABLE IF NOT EXISTS nfse_service_profile_versions (
  id TEXT PRIMARY KEY NOT NULL,
  profile_id TEXT NOT NULL REFERENCES nfse_service_profiles(id) ON DELETE CASCADE,
  version INTEGER NOT NULL,
  valid_from TEXT NOT NULL,
  valid_to TEXT,
  payload_json TEXT,
  created_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS nfse_service_profile_versions_profile_version_unique ON nfse_service_profile_versions(profile_id, version);
CREATE INDEX IF NOT EXISTS nfse_service_profile_versions_profile_idx ON nfse_service_profile_versions(profile_id);

CREATE TABLE IF NOT EXISTS nfse_dps_sequences (
  id TEXT PRIMARY KEY NOT NULL,
  client_id TEXT NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  serie TEXT NOT NULL,
  ambiente TEXT NOT NULL,
  leiaute TEXT NOT NULL,
  next_number INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS nfse_dps_sequences_unique ON nfse_dps_sequences(client_id, serie, ambiente, leiaute);
CREATE INDEX IF NOT EXISTS nfse_dps_sequences_client_idx ON nfse_dps_sequences(client_id);

CREATE TABLE IF NOT EXISTS nfse_authorizations (
  id TEXT PRIMARY KEY NOT NULL,
  client_id TEXT NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  provider TEXT NOT NULL,
  external_ref TEXT NOT NULL,
  outorgante_name TEXT,
  outorgante_document TEXT,
  procurador_name TEXT,
  procurador_document TEXT,
  service_name TEXT,
  valid_from TEXT,
  valid_to TEXT,
  evidence_hash TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS nfse_authorizations_client_provider_ref_unique ON nfse_authorizations(client_id, provider, external_ref);
CREATE INDEX IF NOT EXISTS nfse_authorizations_client_idx ON nfse_authorizations(client_id);

CREATE TABLE IF NOT EXISTS nfse_certificate_leases (
  id TEXT PRIMARY KEY NOT NULL,
  certificate_id TEXT NOT NULL REFERENCES certificates(id) ON DELETE CASCADE,
  client_id TEXT NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  lease_until TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS nfse_certificate_leases_cert_client_unique ON nfse_certificate_leases(certificate_id, client_id);
CREATE INDEX IF NOT EXISTS nfse_certificate_leases_client_idx ON nfse_certificate_leases(client_id);

CREATE TABLE IF NOT EXISTS nfse_jobs (
  id TEXT PRIMARY KEY NOT NULL,
  idempotency_key TEXT NOT NULL UNIQUE,
  client_id TEXT NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'queued',
  attempts INTEGER NOT NULL DEFAULT 0,
  lease_until TEXT,
  payload_hash TEXT,
  leiaute_version TEXT,
  payload_json TEXT,
  result_json TEXT,
  error TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS nfse_jobs_idempotency_key_unique ON nfse_jobs(idempotency_key);
CREATE INDEX IF NOT EXISTS nfse_jobs_client_idx ON nfse_jobs(client_id);
CREATE INDEX IF NOT EXISTS nfse_jobs_status_idx ON nfse_jobs(status);

CREATE TABLE IF NOT EXISTS nfse_notes (
  id TEXT PRIMARY KEY NOT NULL,
  dps_id TEXT NOT NULL UNIQUE,
  client_id TEXT NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  chave_acesso TEXT UNIQUE,
  protocolo TEXT,
  competencia TEXT,
  d_compet TEXT,
  dh_emi TEXT,
  situacao TEXT,
  replaces_note_id TEXT REFERENCES nfse_notes(id) ON DELETE SET NULL,
  snapshot_json TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS nfse_notes_dps_id_unique ON nfse_notes(dps_id);
CREATE UNIQUE INDEX IF NOT EXISTS nfse_notes_chave_acesso_unique ON nfse_notes(chave_acesso);
CREATE INDEX IF NOT EXISTS nfse_notes_client_idx ON nfse_notes(client_id);
CREATE INDEX IF NOT EXISTS nfse_notes_competencia_idx ON nfse_notes(competencia);

CREATE TABLE IF NOT EXISTS nfse_note_events (
  id TEXT PRIMARY KEY NOT NULL,
  note_id TEXT NOT NULL REFERENCES nfse_notes(id) ON DELETE CASCADE,
  tipo TEXT NOT NULL,
  seq INTEGER NOT NULL,
  payload_json TEXT,
  created_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS nfse_note_events_note_tipo_seq_unique ON nfse_note_events(note_id, tipo, seq);
CREATE INDEX IF NOT EXISTS nfse_note_events_note_idx ON nfse_note_events(note_id);

CREATE TABLE IF NOT EXISTS nfse_note_documents (
  id TEXT PRIMARY KEY NOT NULL,
  note_id TEXT NOT NULL REFERENCES nfse_notes(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  relative_path TEXT NOT NULL,
  sha256 TEXT,
  canonicalized INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS nfse_note_documents_note_kind_unique ON nfse_note_documents(note_id, kind);
CREATE INDEX IF NOT EXISTS nfse_note_documents_note_idx ON nfse_note_documents(note_id);

CREATE TABLE IF NOT EXISTS nfse_export_batches (
  id TEXT PRIMARY KEY NOT NULL,
  idempotency_key TEXT NOT NULL UNIQUE,
  client_id TEXT REFERENCES clients(id) ON DELETE SET NULL,
  filters_json TEXT,
  artifact_id TEXT,
  zip_hash TEXT,
  status TEXT NOT NULL DEFAULT 'queued',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS nfse_export_batches_idempotency_key_unique ON nfse_export_batches(idempotency_key);
CREATE INDEX IF NOT EXISTS nfse_export_batches_client_idx ON nfse_export_batches(client_id);
CREATE INDEX IF NOT EXISTS nfse_export_batches_status_idx ON nfse_export_batches(status);
`,
  },
  {
    version: 24,
    name: 'nfse_tomadores_modelo_completo',
    sql: `
-- Modelo completo do tomador (cadastro em lote, BrasilAPI, planilha).
-- Aditiva: só ADD COLUMN; address_json histórico é preservado.
ALTER TABLE nfse_tomadores ADD COLUMN phone TEXT;
ALTER TABLE nfse_tomadores ADD COLUMN tipo TEXT;
ALTER TABLE nfse_tomadores ADD COLUMN cep TEXT;
ALTER TABLE nfse_tomadores ADD COLUMN logradouro TEXT;
ALTER TABLE nfse_tomadores ADD COLUMN numero TEXT;
ALTER TABLE nfse_tomadores ADD COLUMN complemento TEXT;
ALTER TABLE nfse_tomadores ADD COLUMN bairro TEXT;
ALTER TABLE nfse_tomadores ADD COLUMN municipio TEXT;
ALTER TABLE nfse_tomadores ADD COLUMN c_mun TEXT;
ALTER TABLE nfse_tomadores ADD COLUMN uf TEXT;
ALTER TABLE nfse_tomadores ADD COLUMN pais_iso2 TEXT;
ALTER TABLE nfse_tomadores ADD COLUMN nif_exterior TEXT;
ALTER TABLE nfse_tomadores ADD COLUMN inscricao_municipal TEXT;
ALTER TABLE nfse_tomadores ADD COLUMN inscricao_estadual TEXT;
ALTER TABLE nfse_tomadores ADD COLUMN observacao TEXT;
ALTER TABLE nfse_tomadores ADD COLUMN descricao_extra TEXT;
`,
  },
  {
    version: 25,
    name: 'nfse_tax_settings_retencoes_sistematica',
    sql: `
-- Retenções padrão (% sobre o bruto) + sistemática IBS/CBS do Simples + IBS/CBS.
-- Aditiva: só ADD COLUMN; valores existentes continuam válidos.
ALTER TABLE nfse_tax_settings ADD COLUMN simples_sistematica TEXT;
ALTER TABLE nfse_tax_settings ADD COLUMN ibs_aliquota TEXT;
ALTER TABLE nfse_tax_settings ADD COLUMN cbs_aliquota TEXT;
ALTER TABLE nfse_tax_settings ADD COLUMN pis_aliquota TEXT;
ALTER TABLE nfse_tax_settings ADD COLUMN cofins_aliquota TEXT;
ALTER TABLE nfse_tax_settings ADD COLUMN csll_aliquota TEXT;
ALTER TABLE nfse_tax_settings ADD COLUMN irrf_aliquota TEXT;
ALTER TABLE nfse_tax_settings ADD COLUMN inss_aliquota TEXT;
ALTER TABLE nfse_tax_settings ADD COLUMN iss_retido_padrao TEXT;
`,
  },
  {
    version: 26,
    name: 'nfse_nsu_rejeicao_normalizada',
    sql: `
-- Alinhamento de numeração com o portal nacional e central de rejeições.
-- Aditiva: apenas ADD COLUMN; registros existentes continuam válidos.
ALTER TABLE nfse_dps_sequences ADD COLUMN nsu TEXT;
ALTER TABLE nfse_dps_sequences ADD COLUMN ultimo_numero_portal INTEGER;
ALTER TABLE nfse_dps_sequences ADD COLUMN sincronizado_em TEXT;
ALTER TABLE nfse_notes ADD COLUMN erro_normalizado TEXT;
ALTER TABLE nfse_notes ADD COLUMN draft_payload TEXT;
`,
  },
  {
    version: 27,
    name: 'nfse_tax_settings_prestador_endereco',
    sql: `
-- Dados fiscais/endereço do PRESTADOR (empresa emissora) para montar a DPS/NFS-e.
-- Sem cMun/UF/IM reais o emissor nacional rejeita; antes ficavam hardcoded.
-- Aditiva: apenas ADD COLUMN; registros existentes continuam válidos.
ALTER TABLE nfse_tax_settings ADD COLUMN prestador_c_mun TEXT;
ALTER TABLE nfse_tax_settings ADD COLUMN prestador_uf TEXT;
ALTER TABLE nfse_tax_settings ADD COLUMN prestador_inscricao_municipal TEXT;
ALTER TABLE nfse_tax_settings ADD COLUMN prestador_logradouro TEXT;
ALTER TABLE nfse_tax_settings ADD COLUMN prestador_numero TEXT;
ALTER TABLE nfse_tax_settings ADD COLUMN prestador_complemento TEXT;
ALTER TABLE nfse_tax_settings ADD COLUMN prestador_bairro TEXT;
ALTER TABLE nfse_tax_settings ADD COLUMN prestador_cep TEXT;
ALTER TABLE nfse_tax_settings ADD COLUMN prestador_municipio TEXT;
`,
  },
  {
    version: 28,
    name: 'nfse_mvp_operacional_homologacao_param_municipal',
    sql: `
-- Checklist de homologa??o NFSe (MVP piloto): evid?ncias manuais + status por item.
CREATE TABLE IF NOT EXISTS nfse_homologacao_checklist (
  id TEXT PRIMARY KEY NOT NULL,
  scope TEXT NOT NULL DEFAULT 'global',
  client_id TEXT REFERENCES clients(id) ON DELETE CASCADE,
  item_key TEXT NOT NULL,
  category TEXT NOT NULL,
  title TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pendente',
  responsible TEXT,
  evidence_note TEXT,
  evidence_ref TEXT,
  checked_at TEXT,
  updated_by TEXT,
  metadata_json TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS nfse_homologacao_checklist_scope_item_unique
  ON nfse_homologacao_checklist(scope, item_key, IFNULL(client_id, ''));
CREATE INDEX IF NOT EXISTS nfse_homologacao_checklist_scope_idx
  ON nfse_homologacao_checklist(scope, client_id);

-- Parametriza??o municipal (snapshot local/cache; contrato API oficial pode estar pendente).
CREATE TABLE IF NOT EXISTS nfse_municipal_params (
  id TEXT PRIMARY KEY NOT NULL,
  client_id TEXT NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  c_mun TEXT NOT NULL,
  uf TEXT,
  municipio TEXT,
  source TEXT NOT NULL DEFAULT 'manual',
  status TEXT NOT NULL DEFAULT 'pendente',
  payload_json TEXT,
  fetched_at TEXT,
  valid_from TEXT,
  valid_to TEXT,
  notes TEXT,
  updated_by TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS nfse_municipal_params_client_cmun_unique
  ON nfse_municipal_params(client_id, c_mun);
CREATE INDEX IF NOT EXISTS nfse_municipal_params_client_idx
  ON nfse_municipal_params(client_id);
`,
  },
  {
    version: 29,
    name: 'client_contacts',
    sql: `
-- Contatos relevantes do cliente (responsáveis da empresa ou do CPF).
CREATE TABLE IF NOT EXISTS client_contacts (
  id TEXT PRIMARY KEY NOT NULL,
  client_id TEXT NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  phone_fixed TEXT,
  mobile TEXT,
  email TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS client_contacts_client_idx ON client_contacts(client_id);
`,
  },
  {
    version: 30,
    name: 'nfse_coletas_direcao_pdf_oficial',
    sql: `
-- Direção fiscal das notas coletadas pelo ADN: o contribuinte pode figurar
-- como tomador (entrada) OU como emitente (saída na distribuição nacional).
ALTER TABLE nfse_collected_notes ADD COLUMN direcao TEXT NOT NULL DEFAULT 'indefinida';
ALTER TABLE nfse_collected_notes ADD COLUMN pdf_origem TEXT;
UPDATE nfse_collected_notes
   SET direcao = CASE
     WHEN emitente_documento IS NOT NULL
      AND REPLACE(REPLACE(REPLACE(emitente_documento, '.', ''), '-', ''), '/', '') =
          (SELECT REPLACE(REPLACE(REPLACE(c.document, '.', ''), '-', ''), '/', '')
             FROM clients c WHERE c.id = nfse_collected_notes.client_id)
       THEN 'saida'
     ELSE 'entrada'
   END
 WHERE emitente_documento IS NOT NULL;
CREATE INDEX IF NOT EXISTS nfse_collected_notes_direcao_idx
  ON nfse_collected_notes(client_id, direcao);
`,
  },
  {
    version: 31,
    name: 'dfe_module_tables',
    sql: `
CREATE TABLE IF NOT EXISTS dfe_nsu_control (
  company_id TEXT NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  cnpj TEXT NOT NULL,
  ult_nsu TEXT NOT NULL DEFAULT '000000000000000',
  max_nsu TEXT NOT NULL DEFAULT '000000000000000',
  last_sync_at TEXT,
  last_error TEXT,
  status TEXT NOT NULL DEFAULT 'idle',
  backoff_until TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (company_id, cnpj)
);
CREATE INDEX IF NOT EXISTS dfe_nsu_control_company_idx ON dfe_nsu_control(company_id);

CREATE TABLE IF NOT EXISTS dfe_documents (
  id TEXT PRIMARY KEY NOT NULL,
  company_id TEXT NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  chave_acesso TEXT NOT NULL,
  modelo TEXT NOT NULL,
  tipo TEXT NOT NULL,
  nsu TEXT,
  status TEXT NOT NULL DEFAULT 'RESUMO',
  emitente_cnpj TEXT,
  emitente_nome TEXT,
  valor_total TEXT,
  data_emissao TEXT,
  xml_path TEXT,
  xml_hash TEXT,
  raw_resumo_json TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS dfe_documents_company_chave_unique ON dfe_documents(company_id, chave_acesso);
CREATE INDEX IF NOT EXISTS dfe_documents_company_modelo_idx ON dfe_documents(company_id, modelo);
CREATE INDEX IF NOT EXISTS dfe_documents_status_idx ON dfe_documents(status);

CREATE TABLE IF NOT EXISTS dfe_events (
  id TEXT PRIMARY KEY NOT NULL,
  dfe_document_id TEXT REFERENCES dfe_documents(id) ON DELETE SET NULL,
  chave_acesso TEXT NOT NULL,
  tp_evento TEXT NOT NULL,
  descricao_evento TEXT,
  nsu TEXT,
  xml_path TEXT,
  data_evento TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS dfe_events_chave_idx ON dfe_events(chave_acesso);
CREATE INDEX IF NOT EXISTS dfe_events_doc_idx ON dfe_events(dfe_document_id);

CREATE TABLE IF NOT EXISTS dfe_sync_logs (
  id TEXT PRIMARY KEY NOT NULL,
  company_id TEXT NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  ult_nsu_inicio TEXT,
  ult_nsu_fim TEXT,
  qtd_documentos INTEGER NOT NULL DEFAULT 0,
  qtd_eventos INTEGER NOT NULL DEFAULT 0,
  cstat TEXT,
  erro TEXT,
  duracao_ms INTEGER,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS dfe_sync_logs_company_idx ON dfe_sync_logs(company_id);
`,
  },
  {
    version: 32,
    name: 'dfe_documents_extended_columns',
    sql: `
ALTER TABLE dfe_documents ADD COLUMN destinatario_cnpj TEXT;
ALTER TABLE dfe_documents ADD COLUMN destinatario_nome TEXT;
ALTER TABLE dfe_documents ADD COLUMN tomador_cnpj TEXT;
ALTER TABLE dfe_documents ADD COLUMN tomador_nome TEXT;
ALTER TABLE dfe_documents ADD COLUMN cfop TEXT;
ALTER TABLE dfe_documents ADD COLUMN numero TEXT;
ALTER TABLE dfe_documents ADD COLUMN serie TEXT;

CREATE INDEX IF NOT EXISTS dfe_documents_data_emissao_idx ON dfe_documents(data_emissao);
CREATE INDEX IF NOT EXISTS dfe_documents_emitente_cnpj_idx ON dfe_documents(emitente_cnpj);
CREATE INDEX IF NOT EXISTS dfe_documents_destinatario_cnpj_idx ON dfe_documents(destinatario_cnpj);
`,
  },
  {
    // CT-e (57/67) e MDF-e (58) via distribuição nacional própria: controle de
    // NSU por serviço em tabela nova (a da NF-e fica intocada), coluna de
    // serviço nos logs e polos extras/proveniência em dfe_documents.
    version: 33,
    name: 'dfe_servico_nsu_cte_mdfe',
    sql: `
CREATE TABLE IF NOT EXISTS dfe_service_nsu_control (
  company_id TEXT NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  cnpj TEXT NOT NULL,
  service TEXT NOT NULL DEFAULT 'cte' CHECK (service IN ('cte', 'mdfe')),
  ambiente TEXT NOT NULL DEFAULT 'producao' CHECK (ambiente IN ('producao', 'homologacao')),
  ult_nsu TEXT NOT NULL DEFAULT '000000000000000',
  max_nsu TEXT NOT NULL DEFAULT '000000000000000',
  last_sync_at TEXT,
  last_error TEXT,
  status TEXT NOT NULL DEFAULT 'idle',
  backoff_until TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (company_id, cnpj, service, ambiente)
);
CREATE INDEX IF NOT EXISTS dfe_service_nsu_control_company_idx ON dfe_service_nsu_control(company_id);
ALTER TABLE dfe_sync_logs ADD COLUMN service TEXT NOT NULL DEFAULT 'nfe';
ALTER TABLE dfe_documents ADD COLUMN remetente_cnpj TEXT;
ALTER TABLE dfe_documents ADD COLUMN remetente_nome TEXT;
ALTER TABLE dfe_documents ADD COLUMN expedidor_cnpj TEXT;
ALTER TABLE dfe_documents ADD COLUMN expedidor_nome TEXT;
ALTER TABLE dfe_documents ADD COLUMN recebedor_cnpj TEXT;
ALTER TABLE dfe_documents ADD COLUMN recebedor_nome TEXT;
ALTER TABLE dfe_documents ADD COLUMN consulta_cnpj TEXT;
`,
  },
  {
    // Pipeline durável de ingestão (backfill em massa): inbox com raw por NSU,
    // quarentena com motivo, fila de jobs (PDF/ciência/completude) e estado
    // do PDF no documento. Aditiva — não altera tabelas/fluxos existentes.
    version: 34,
    name: 'dfe_inbox_quarantine_jobs',
    sql: `
CREATE TABLE IF NOT EXISTS dfe_inbox_items (
  id TEXT PRIMARY KEY NOT NULL,
  company_id TEXT NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  cnpj_consulta TEXT NOT NULL,
  service TEXT NOT NULL DEFAULT 'nfe' CHECK (service IN ('nfe', 'cte', 'mdfe')),
  ambiente TEXT NOT NULL DEFAULT 'producao' CHECK (ambiente IN ('producao', 'homologacao')),
  nsu TEXT,
  schema_name TEXT,
  xml_hash TEXT NOT NULL,
  xml_path TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'received' CHECK (status IN ('received', 'applied', 'quarantined', 'duplicate')),
  reason_code TEXT,
  reason_message TEXT,
  parser_version TEXT NOT NULL DEFAULT '2',
  attempt_count INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  applied_at TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS dfe_inbox_nsu_unique
  ON dfe_inbox_items(company_id, cnpj_consulta, service, ambiente, nsu)
  WHERE nsu IS NOT NULL AND nsu <> '';
CREATE INDEX IF NOT EXISTS dfe_inbox_status_idx ON dfe_inbox_items(status, created_at);
CREATE INDEX IF NOT EXISTS dfe_inbox_company_status_idx ON dfe_inbox_items(company_id, status);

CREATE TABLE IF NOT EXISTS dfe_quarantine (
  id TEXT PRIMARY KEY NOT NULL,
  inbox_item_id TEXT NOT NULL UNIQUE REFERENCES dfe_inbox_items(id) ON DELETE CASCADE,
  company_id TEXT NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  cnpj_consulta TEXT NOT NULL,
  service TEXT NOT NULL DEFAULT 'nfe',
  ambiente TEXT NOT NULL DEFAULT 'producao',
  nsu TEXT,
  chave_acesso TEXT,
  reason_code TEXT NOT NULL,
  reason_message TEXT,
  schema_name TEXT,
  xml_hash TEXT NOT NULL,
  xml_path TEXT NOT NULL,
  parser_version TEXT NOT NULL DEFAULT '2',
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'resolved', 'dead')),
  attempt_count INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  resolved_at TEXT
);
CREATE INDEX IF NOT EXISTS dfe_quarantine_status_idx ON dfe_quarantine(status, created_at);
CREATE INDEX IF NOT EXISTS dfe_quarantine_company_idx ON dfe_quarantine(company_id, status);

CREATE TABLE IF NOT EXISTS dfe_jobs (
  id TEXT PRIMARY KEY NOT NULL,
  job_type TEXT NOT NULL,
  company_id TEXT NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  cnpj TEXT,
  service TEXT NOT NULL DEFAULT 'nfe',
  ambiente TEXT NOT NULL DEFAULT 'producao',
  chave_acesso TEXT,
  dfe_document_id TEXT REFERENCES dfe_documents(id) ON DELETE SET NULL,
  dedupe_key TEXT NOT NULL UNIQUE,
  priority INTEGER NOT NULL DEFAULT 100,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'running', 'retry', 'done', 'dead', 'cancelled')),
  attempts INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL DEFAULT 5,
  next_run_at TEXT NOT NULL,
  lease_expires_at TEXT,
  claimed_by TEXT,
  last_error_code TEXT,
  last_error TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  completed_at TEXT
);
CREATE INDEX IF NOT EXISTS dfe_jobs_due_idx ON dfe_jobs(status, next_run_at, priority);
CREATE INDEX IF NOT EXISTS dfe_jobs_company_idx ON dfe_jobs(company_id, job_type, status);

ALTER TABLE dfe_sync_logs ADD COLUMN recebidos INTEGER NOT NULL DEFAULT 0;
ALTER TABLE dfe_sync_logs ADD COLUMN docs_novos INTEGER NOT NULL DEFAULT 0;
ALTER TABLE dfe_sync_logs ADD COLUMN docs_upgrade INTEGER NOT NULL DEFAULT 0;
ALTER TABLE dfe_sync_logs ADD COLUMN duplicados INTEGER NOT NULL DEFAULT 0;
ALTER TABLE dfe_sync_logs ADD COLUMN quarentena INTEGER NOT NULL DEFAULT 0;

ALTER TABLE dfe_documents ADD COLUMN pdf_status TEXT NOT NULL DEFAULT 'desconhecido';
ALTER TABLE dfe_documents ADD COLUMN parser_version TEXT;
ALTER TABLE dfe_documents ADD COLUMN xml_verified_at TEXT;
CREATE INDEX IF NOT EXISTS dfe_documents_pdf_status_idx ON dfe_documents(pdf_status);
`,
  },
  {
    // Paginação server-side da listagem (lazy loading): metadados materializados
    // por documento para filtrar/ordenar/somar no SQL sem enriquecer o acervo inteiro.
    // Backfill JS idempotente roda na primeira consulta paginada (linhas legadas).
    version: 35,
    name: 'dfe_documents_list_metadata',
    sql: `
ALTER TABLE dfe_documents ADD COLUMN valor_centavos INTEGER;
ALTER TABLE dfe_documents ADD COLUMN search_blob TEXT;
ALTER TABLE dfe_documents ADD COLUMN sort_ts INTEGER;
ALTER TABLE dfe_documents ADD COLUMN emission_ymd TEXT;
CREATE INDEX IF NOT EXISTS dfe_documents_company_sort_idx ON dfe_documents(company_id, sort_ts DESC);
CREATE INDEX IF NOT EXISTS dfe_documents_sort_idx ON dfe_documents(sort_ts DESC);
CREATE INDEX IF NOT EXISTS dfe_documents_emission_ymd_idx ON dfe_documents(emission_ymd);
`,
  },
  {
    // Cursor NSU da NF-e por ambiente: PK tripla (company_id, cnpj, ambiente)
    // espelhando dfe_service_nsu_control (v33) — cada Ambiente Nacional tem
    // sequência própria; linhas existentes viram 'producao'. Rebuild seguro
    // dentro da transação do runner: dfe_nsu_control é tabela-folha (nenhuma
    // tabela a referencia via FK; ela referencia clients), logo DROP/RENAME
    // não quebra FKs filhas. PRAGMA foreign_keys é no-op dentro de transação,
    // por isso não é alternado aqui (banco roda com foreign_keys=ON).
    // dfe_sync_logs ganha a trilha de coleta (ambiente/CNPJ consultado,
    // qtd entradas/saídas, origem) e vira append-only via triggers — mesmo
    // padrão de audit_events (v1). Só há INSERTs em dfe_sync_logs no código.
    version: 36,
    name: 'dfe_nsu_control_ambiente_sync_logs_trilha',
    sql: `
CREATE TABLE dfe_nsu_control_new (
  company_id TEXT NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  cnpj TEXT NOT NULL,
  ambiente TEXT NOT NULL DEFAULT 'producao' CHECK (ambiente IN ('producao', 'homologacao')),
  ult_nsu TEXT NOT NULL DEFAULT '000000000000000',
  max_nsu TEXT NOT NULL DEFAULT '000000000000000',
  last_sync_at TEXT,
  last_error TEXT,
  status TEXT NOT NULL DEFAULT 'idle',
  backoff_until TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (company_id, cnpj, ambiente)
);
INSERT INTO dfe_nsu_control_new (
  company_id, cnpj, ambiente, ult_nsu, max_nsu, last_sync_at, last_error,
  status, backoff_until, created_at, updated_at
)
SELECT company_id, cnpj, 'producao', ult_nsu, max_nsu, last_sync_at, last_error,
  status, backoff_until, created_at, updated_at
FROM dfe_nsu_control;
DROP TABLE dfe_nsu_control;
ALTER TABLE dfe_nsu_control_new RENAME TO dfe_nsu_control;
CREATE INDEX IF NOT EXISTS dfe_nsu_control_company_idx ON dfe_nsu_control(company_id);

ALTER TABLE dfe_sync_logs ADD COLUMN ambiente TEXT;
ALTER TABLE dfe_sync_logs ADD COLUMN cnpj_consulta TEXT;
ALTER TABLE dfe_sync_logs ADD COLUMN qtd_entradas INTEGER NOT NULL DEFAULT 0;
ALTER TABLE dfe_sync_logs ADD COLUMN qtd_saidas INTEGER NOT NULL DEFAULT 0;
ALTER TABLE dfe_sync_logs ADD COLUMN origem TEXT;
CREATE INDEX IF NOT EXISTS dfe_sync_logs_company_cnpj_ambiente_idx
  ON dfe_sync_logs(company_id, cnpj_consulta, ambiente);

CREATE TRIGGER IF NOT EXISTS dfe_sync_logs_no_update
BEFORE UPDATE ON dfe_sync_logs
BEGIN
  SELECT RAISE(ABORT, 'dfe_sync_logs é append-only');
END;

CREATE TRIGGER IF NOT EXISTS dfe_sync_logs_no_delete
BEFORE DELETE ON dfe_sync_logs
BEGIN
  SELECT RAISE(ABORT, 'dfe_sync_logs é append-only');
END;
`,
  },
  {
    // Cursor NSU persistido das tomadas NFS-e (ADN/SEFIN): uma linha por
    // (cliente, ambiente, CNPJ consultado) espelhando dfe_service_nsu_control
    // (v33) — aditiva, tabela nova, nenhuma tabela existente é tocada.
    version: 37,
    name: 'nfse_nsu_control_cursor',
    sql: `
CREATE TABLE IF NOT EXISTS nfse_nsu_control (
  client_id TEXT NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  ambiente TEXT NOT NULL DEFAULT 'producao' CHECK (ambiente IN ('producao', 'homologacao')),
  cnpj_consulta TEXT NOT NULL,
  ult_nsu TEXT NOT NULL DEFAULT '0',
  last_sync_at TEXT,
  last_error TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (client_id, ambiente, cnpj_consulta)
);
CREATE INDEX IF NOT EXISTS nfse_nsu_control_client_idx ON nfse_nsu_control(client_id);
`,
  },
  {
    // Cobertura de notas EMITIDAS (SAÍDA) por competência: estado durável do
    // worker autônomo de portal (solicitar/baixar/corrigir por mês), pois a
    // distribuição nacional nunca entrega a NF-e ao emitente (NT 2014.002).
    // Aditiva, tabela nova — nenhuma tabela existente é tocada.
    version: 38,
    name: 'dfe_saida_coverage',
    sql: `
CREATE TABLE IF NOT EXISTS dfe_saida_coverage (
  company_id TEXT NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  cnpj TEXT NOT NULL,
  competencia TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pendente',
  requested_at TEXT,
  downloaded_at TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  next_retry_at TEXT,
  last_error TEXT,
  last_step TEXT,
  last_outcome TEXT,
  docs_count INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (company_id, cnpj, competencia)
);
CREATE INDEX IF NOT EXISTS dfe_saida_coverage_status_idx ON dfe_saida_coverage(status);
CREATE INDEX IF NOT EXISTS dfe_saida_coverage_company_idx ON dfe_saida_coverage(company_id);
`,
  },
  {
    // F2 do plano de NFS-e somente coleta: backoff e contador de erros do
    // cursor NFS-e para o Worker respeitar a janela do ADN. Aditiva.
    version: 39,
    name: 'nfse_nsu_control_backoff',
    sql: `
ALTER TABLE nfse_nsu_control ADD COLUMN backoff_until TEXT;
ALTER TABLE nfse_nsu_control ADD COLUMN error_count INTEGER NOT NULL DEFAULT 0;
CREATE INDEX IF NOT EXISTS nfse_nsu_control_backoff_idx ON nfse_nsu_control(backoff_until);
`,
  },
  {
    // F6 do plano de NFS-e somente coleta. Destrutiva e deliberada:
    // 1) preserva o histórico de notas EMITIDAS importando o índice para o
    //    acervo de coletas (mesmos relativePath do disco, sem copiar arquivo);
    // 2) remove as tabelas de emissão;
    // 3) remove as colunas de emissor de clients.
    // `nfse_collected_notes`, `nfse_nsu_control` e `nfse_tax_settings` NÃO são
    // tocadas. Executada uma única vez pelo runner versionado.
    version: 40,
    name: 'nfse_somente_coleta',
    sql: `
INSERT INTO nfse_collected_notes (
  id, client_id, chave_acesso, numero, competencia, emitente_nome, emitente_documento,
  valor_centavos, situacao, xml_relative_path, pdf_relative_path, xml_sha256, pdf_sha256,
  direcao, pdf_origem, origem, created_at, updated_at
)
SELECT
  'legado-' || n.id,
  n.client_id,
  n.chave_acesso,
  NULL,
  n.competencia,
  NULL,
  NULL,
  NULL,
  COALESCE(n.situacao, 'coletada'),
  (SELECT d.relative_path FROM nfse_note_documents d WHERE d.note_id = n.id AND d.kind = 'xml' LIMIT 1),
  (SELECT d.relative_path FROM nfse_note_documents d WHERE d.note_id = n.id AND d.kind = 'pdf' LIMIT 1),
  (SELECT d.sha256 FROM nfse_note_documents d WHERE d.note_id = n.id AND d.kind = 'xml' LIMIT 1),
  (SELECT d.sha256 FROM nfse_note_documents d WHERE d.note_id = n.id AND d.kind = 'pdf' LIMIT 1),
  'saida',
  NULL,
  'import',
  n.created_at,
  n.updated_at
FROM nfse_notes n
WHERE n.chave_acesso IS NOT NULL
  AND NOT EXISTS (
    SELECT 1 FROM nfse_collected_notes c
    WHERE c.client_id = n.client_id AND c.chave_acesso = n.chave_acesso
  );

DROP TABLE IF EXISTS nfse_note_events;
DROP TABLE IF EXISTS nfse_note_documents;
DROP TABLE IF EXISTS nfse_notes;
DROP TABLE IF EXISTS nfse_jobs;
DROP TABLE IF EXISTS nfse_dps_sequences;
DROP TABLE IF EXISTS nfse_certificate_leases;
DROP TABLE IF EXISTS nfse_service_profile_versions;
DROP TABLE IF EXISTS nfse_service_profiles;
DROP TABLE IF EXISTS nfse_tomadores;
DROP TABLE IF EXISTS nfse_export_batches;
DROP TABLE IF EXISTS nfse_homologacao_checklist;
DROP TABLE IF EXISTS nfse_municipal_params;
DROP TABLE IF EXISTS nfse_authorizations;

ALTER TABLE clients DROP COLUMN nfse_emission_enabled;
ALTER TABLE clients DROP COLUMN nfse_enabled_at;
ALTER TABLE clients DROP COLUMN nfse_enabled_by;
ALTER TABLE clients DROP COLUMN nfse_enabled_reason;
ALTER TABLE clients DROP COLUMN nfse_enabled_approved_by;
`,
  },
  {
    // D3 do plano: os dados tributários do prestador existiam só para montar a
    // DPS. Com a emissão descontinuada (ADR 0019), a tabela é removida.
    version: 41,
    name: 'remove_nfse_tax_settings',
    sql: `
DROP TABLE IF EXISTS nfse_tax_settings;
`,
  },
  {
    // Decisão do dono (09/dez/2026): a coleta NFS-e consulta todas as empresas
    // sem habilitação manual. Os padrões novos já nascem ligados; esta migração
    // alinha bancos existentes. As flags continuam valendo como kill-switch em
    // /nfse/integracao (desligar mantém o comportamento fail-closed anterior).
    version: 42,
    name: 'nfse_coleta_automatica_por_padrao',
    sql: `
UPDATE settings
SET value_json = json_set(
      value_json,
      '$.nfseRealTransportEnabled', json('true'),
      '$.nfseProductionEnabled', json('true')
    ),
    updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
WHERE key = 'app' AND json_valid(value_json);
`,
  },
  {
    // Fila durável de recuperação de NF-e por chave de acesso: o usuário
    // cola/importa chaves de períodos passados e o orquestrador consulta uma a
    // uma (consChNFe), encaminhando notas emitidas (641) para o portal DT-e.
    version: 43,
    name: 'dfe_chave_jobs',
    sql: `
CREATE TABLE IF NOT EXISTS dfe_chave_jobs (
  id TEXT PRIMARY KEY NOT NULL,
  company_id TEXT NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  cnpj TEXT NOT NULL,
  chave_acesso TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pendente',
  origem TEXT NOT NULL DEFAULT 'manual',
  attempts INTEGER NOT NULL DEFAULT 0,
  next_retry_at TEXT,
  last_error TEXT,
  cstat TEXT,
  document_id TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS dfe_chave_jobs_company_chave_unique
  ON dfe_chave_jobs(company_id, chave_acesso);
CREATE INDEX IF NOT EXISTS dfe_chave_jobs_status_idx
  ON dfe_chave_jobs(status, next_retry_at);
CREATE INDEX IF NOT EXISTS dfe_chave_jobs_company_idx ON dfe_chave_jobs(company_id);
`,
  },
  {
    // Historico append-only da coleta de SAIDA (rastreabilidade completa):
    // cada tentativa/acao (solicitar/baixar/importar/captura) vira registro.
    version: 44,
    name: 'dfe_saida_runs_history',
    sql: `
CREATE TABLE IF NOT EXISTS dfe_saida_runs (
  id TEXT PRIMARY KEY NOT NULL,
  company_id TEXT NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  cnpj TEXT,
  competencia TEXT,
  action TEXT NOT NULL,
  origin TEXT NOT NULL,
  status TEXT NOT NULL,
  reason_code TEXT,
  detail TEXT,
  session_id TEXT,
  docs_imported INTEGER NOT NULL DEFAULT 0,
  docs_updated INTEGER NOT NULL DEFAULT 0,
  docs_rejected INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS dfe_saida_runs_company_idx ON dfe_saida_runs(company_id, created_at);
CREATE INDEX IF NOT EXISTS dfe_saida_runs_competencia_idx ON dfe_saida_runs(company_id, competencia);
`,
  },
  {
    // Módulo de E-mail (peer da comunicação). A flag send_to_client vive no
    // vínculo cliente↔obrigação porque o envio é uma preferência do cliente,
    // não do catálogo global de obrigações. Segredos ficam no cofre; estas
    // tabelas só guardam metadados e corpos cifrados.
    version: 45,
    name: 'email_module',
    sql: `
ALTER TABLE client_obligations ADD COLUMN send_to_client INTEGER NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS email_accounts (
  id TEXT PRIMARY KEY NOT NULL,
  label TEXT NOT NULL,
  provider TEXT NOT NULL CHECK (provider IN ('zoho','google','microsoft','outlook','generic')),
  email_address TEXT NOT NULL,
  display_name TEXT,
  auth_kind TEXT NOT NULL CHECK (auth_kind IN ('password','app_password','oauth2')),
  transport TEXT NOT NULL DEFAULT 'smtp_imap' CHECK (transport IN ('smtp_imap','microsoft_graph')),
  smtp_host TEXT, smtp_port INTEGER, smtp_secure INTEGER,
  imap_host TEXT, imap_port INTEGER, imap_secure INTEGER,
  oauth_tenant TEXT, oauth_issuer TEXT, region TEXT,
  oauth_granted_scopes TEXT,
  preset_version INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL DEFAULT 'disconnected'
    CHECK (status IN ('disconnected','connected','auth_error','offline','disabled')),
  is_default INTEGER NOT NULL DEFAULT 0,
  last_sync_at TEXT,
  last_error TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (email_address)
);
CREATE UNIQUE INDEX IF NOT EXISTS email_accounts_one_default
  ON email_accounts(is_default) WHERE is_default = 1;

CREATE TABLE IF NOT EXISTS email_credentials (
  account_id TEXT NOT NULL REFERENCES email_accounts(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('password','access_token','refresh_token')),
  secret_enc TEXT NOT NULL,
  vault_ref TEXT NOT NULL,
  expires_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (account_id, kind)
);

CREATE TABLE IF NOT EXISTS email_folders (
  account_id TEXT NOT NULL REFERENCES email_accounts(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  delimiter TEXT,
  special_use TEXT,
  uid_validity INTEGER,
  is_selectable INTEGER NOT NULL DEFAULT 1,
  PRIMARY KEY (account_id, name)
);

CREATE TABLE IF NOT EXISTS email_sync_state (
  account_id TEXT NOT NULL REFERENCES email_accounts(id) ON DELETE CASCADE,
  folder TEXT NOT NULL DEFAULT 'INBOX',
  uid_validity INTEGER,
  uid_next INTEGER,
  modseq INTEGER,
  delta_link TEXT,
  delta_expires_at TEXT,
  graph_folder_id TEXT,
  last_sync_at TEXT,
  last_error TEXT,
  PRIMARY KEY (account_id, folder)
);

CREATE TABLE IF NOT EXISTS email_messages (
  id TEXT PRIMARY KEY NOT NULL,
  account_id TEXT NOT NULL REFERENCES email_accounts(id) ON DELETE CASCADE,
  direction TEXT NOT NULL CHECK (direction IN ('in','out')),
  message_id TEXT,
  provider_ref TEXT,
  in_reply_to TEXT,
  references_json TEXT,
  thread_id TEXT,
  from_json TEXT NOT NULL,
  to_json TEXT NOT NULL,
  cc_json TEXT,
  bcc_json TEXT,
  subject TEXT,
  sent_at TEXT,
  snippet TEXT,
  size_bytes INTEGER,
  body_text_enc TEXT,
  body_html_enc TEXT,
  has_attachments INTEGER NOT NULL DEFAULT 0,
  folder TEXT NOT NULL DEFAULT 'INBOX',
  uid INTEGER,
  seen INTEGER NOT NULL DEFAULT 0,
  archived INTEGER NOT NULL DEFAULT 0,
  is_dsn INTEGER NOT NULL DEFAULT 0,
  auth_results_json TEXT,
  client_id TEXT REFERENCES clients(id) ON DELETE SET NULL,
  delivery_id TEXT REFERENCES obligation_deliveries(id) ON DELETE SET NULL,
  parsed_intent TEXT CHECK (parsed_intent IN ('yes','no','opt_out','ambiguous')),
  reviewed_intent TEXT CHECK (reviewed_intent IN ('yes','no','opt_out','ambiguous')),
  reviewed_by TEXT,
  reviewed_at TEXT,
  created_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS email_messages_message_id
  ON email_messages(account_id, message_id) WHERE message_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS email_messages_folder_uid
  ON email_messages(account_id, folder, uid) WHERE uid IS NOT NULL;
CREATE INDEX IF NOT EXISTS email_messages_inbox_idx
  ON email_messages(account_id, folder, sent_at DESC);
CREATE INDEX IF NOT EXISTS email_messages_thread_idx
  ON email_messages(account_id, thread_id, sent_at);
CREATE INDEX IF NOT EXISTS email_messages_client_idx
  ON email_messages(client_id, sent_at);

CREATE TABLE IF NOT EXISTS email_attachments (
  id TEXT PRIMARY KEY NOT NULL,
  email_id TEXT NOT NULL REFERENCES email_messages(id) ON DELETE CASCADE,
  filename TEXT NOT NULL,
  mime TEXT NOT NULL,
  size_bytes INTEGER NOT NULL,
  sha256 TEXT NOT NULL,
  content_id TEXT,
  storage_path TEXT,
  scan_status TEXT NOT NULL DEFAULT 'pending'
    CHECK (scan_status IN ('pending','clean','blocked')),
  blocked_reason TEXT
);

CREATE TABLE IF NOT EXISTS email_drafts (
  id TEXT PRIMARY KEY NOT NULL,
  account_id TEXT NOT NULL REFERENCES email_accounts(id) ON DELETE CASCADE,
  revision INTEGER NOT NULL DEFAULT 1,
  to_json TEXT NOT NULL, cc_json TEXT, bcc_json TEXT,
  subject TEXT,
  body_text_enc TEXT, body_html_enc TEXT,
  in_reply_to TEXT, references_json TEXT,
  attachments_json TEXT,
  sent_message_id TEXT,
  sent_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS email_outbox (
  id TEXT PRIMARY KEY NOT NULL,
  account_id TEXT REFERENCES email_accounts(id) ON DELETE SET NULL,
  draft_id TEXT REFERENCES email_drafts(id) ON DELETE SET NULL,
  client_id TEXT REFERENCES clients(id) ON DELETE SET NULL,
  delivery_id TEXT REFERENCES obligation_deliveries(id) ON DELETE SET NULL,
  document_file_id TEXT REFERENCES document_files(id) ON DELETE SET NULL,
  kind TEXT NOT NULL DEFAULT 'document_notice'
    CHECK (kind IN ('document_notice','broadcast','reply','test')),
  to_json TEXT NOT NULL,
  cc_json TEXT,
  bcc_json TEXT,
  subject TEXT,
  body_enc TEXT NOT NULL,
  attachment_name TEXT,
  status TEXT NOT NULL DEFAULT 'queued'
    CHECK (status IN ('queued','sending','sent','failed','attention','cancelled')),
  attempts INTEGER NOT NULL DEFAULT 0,
  next_attempt_at TEXT,
  undo_until TEXT,
  last_error_code TEXT,
  idempotency_key TEXT NOT NULL UNIQUE,
  provider_message_id TEXT,
  sent_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS email_outbox_status_idx ON email_outbox(status, next_attempt_at);
CREATE INDEX IF NOT EXISTS email_outbox_client_idx ON email_outbox(client_id, created_at);

CREATE TABLE IF NOT EXISTS email_signatures (
  id TEXT PRIMARY KEY NOT NULL,
  account_id TEXT REFERENCES email_accounts(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  body TEXT NOT NULL,
  is_default INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS email_sync_runs (
  id TEXT PRIMARY KEY NOT NULL,
  account_id TEXT NOT NULL REFERENCES email_accounts(id) ON DELETE CASCADE,
  folder TEXT,
  started_at TEXT NOT NULL,
  finished_at TEXT,
  fetched INTEGER NOT NULL DEFAULT 0,
  stored INTEGER NOT NULL DEFAULT 0,
  errors INTEGER NOT NULL DEFAULT 0,
  error_code TEXT,
  error_message TEXT,
  latency_ms INTEGER
);
CREATE INDEX IF NOT EXISTS email_sync_runs_account_idx
  ON email_sync_runs(account_id, started_at DESC);

CREATE TABLE IF NOT EXISTS broadcasts (
  id TEXT PRIMARY KEY NOT NULL,
  title TEXT NOT NULL,
  channel TEXT NOT NULL CHECK (channel IN ('whatsapp','email','both')),
  template_key TEXT,
  subject TEXT,
  body TEXT NOT NULL,
  media_id TEXT,
  status TEXT NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft','pending_approval','scheduled','running','paused','completed','cancelled')),
  scheduled_at TEXT,
  approved_at TEXT,
  approved_by TEXT,
  started_at TEXT,
  finished_at TEXT,
  created_at TEXT NOT NULL,
  created_by TEXT,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS broadcasts_status_idx ON broadcasts(status, scheduled_at);

CREATE TABLE IF NOT EXISTS broadcast_recipients (
  id TEXT PRIMARY KEY NOT NULL,
  broadcast_id TEXT NOT NULL REFERENCES broadcasts(id) ON DELETE CASCADE,
  client_id TEXT NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  channel_id TEXT,
  provider TEXT NOT NULL CHECK (provider IN ('whatsapp','email')),
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending','sending','sent','failed','skipped_opted_out','skipped_no_channel','skipped_unverified')),
  message_id TEXT,
  error_code TEXT,
  sent_at TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS broadcast_recipients_broadcast_idx
  ON broadcast_recipients(broadcast_id, status);
CREATE UNIQUE INDEX IF NOT EXISTS broadcast_recipients_unique
  ON broadcast_recipients(broadcast_id, client_id, provider);

CREATE TABLE IF NOT EXISTS communication_schedules (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('broadcast','delivery_notice','delivery_documents')),
  payload_json TEXT NOT NULL,
  recurrence TEXT NOT NULL CHECK (recurrence IN ('once','daily','weekly','monthly')),
  run_at TEXT NOT NULL,
  timezone TEXT NOT NULL DEFAULT 'America/Fortaleza',
  weekdays_json TEXT,
  day_of_month INTEGER,
  next_run_at TEXT,
  last_run_at TEXT,
  enabled INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  created_by TEXT,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS communication_schedules_next_idx
  ON communication_schedules(enabled, next_run_at);
`,
  },
  {
    // Fila DEDICADA do download pelo portal da SEFAZ-CE (SIGA/SIGET), separada
    // de dfe_chave_jobs: a chave sai da distribuição nacional (641) e é
    // processada no portal com lease próprio. dfe_portal_scans guarda o cursor
    // do SIGA por empresa para não rebaixar/invalidar a varredura a cada job.
    // Aditiva, tabelas novas — nenhuma tabela existente é tocada.
    version: 46,
    name: 'dfe_portal_jobs',
    sql: `
CREATE TABLE IF NOT EXISTS dfe_portal_jobs (
  id TEXT PRIMARY KEY NOT NULL,
  company_id TEXT NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  cnpj TEXT NOT NULL,
  chave_acesso TEXT NOT NULL,
  origem TEXT NOT NULL DEFAULT 'siga',
  status TEXT NOT NULL DEFAULT 'pendente',
  attempts INTEGER NOT NULL DEFAULT 0,
  next_retry_at TEXT,
  last_error TEXT,
  http_status INTEGER,
  document_id TEXT,
  source_ref TEXT,
  locked_at TEXT,
  locked_until TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS dfe_portal_jobs_company_chave_unique ON dfe_portal_jobs(company_id, chave_acesso);
CREATE INDEX IF NOT EXISTS dfe_portal_jobs_status_idx ON dfe_portal_jobs(status, next_retry_at);
CREATE INDEX IF NOT EXISTS dfe_portal_jobs_company_idx ON dfe_portal_jobs(company_id, status);

CREATE TABLE IF NOT EXISTS dfe_portal_scans (
  company_id TEXT PRIMARY KEY NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  cnpj TEXT,
  status TEXT NOT NULL DEFAULT 'aguardando',
  cursor TEXT,
  last_scan_at TEXT,
  next_scan_at TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS dfe_portal_scans_status_idx ON dfe_portal_scans(status, next_scan_at);
`,
  },
  {
    // Tipo do documento no acervo NFS-e. Eventos da NFS-e (cancelamento/
    // substituição) NÃO são notas: nunca entram na listagem nem nos contadores.
    // NULL = linha legada ainda não classificada; a normalização lê o XML
    // arquivado e grava nfse/evento/outro. Linha sem XML não prova ser NFS-e:
    // fica 'indeterminado' (visível), nunca afirmada como nota fiscal.
    version: 47,
    name: 'nfse_collected_tipo_documento',
    sql: `
ALTER TABLE nfse_collected_notes ADD COLUMN tipo_documento TEXT;
UPDATE nfse_collected_notes SET tipo_documento = 'indeterminado' WHERE xml_relative_path IS NULL;
CREATE INDEX IF NOT EXISTS nfse_collected_notes_tipo_idx ON nfse_collected_notes(tipo_documento);
`,
  },
  {
    // Eventos da NFS-e (cancelamento/substituição/manifestação) como
    // documentos próprios: nunca colidem com a nota, sobrevivem à ausência
    // dela e são reaplicados quando a nota chega. `dedupe_key` = Id do evento
    // (EVT...) ou chave+tipo+sequência; `efeito` é a situação comprovada;
    // `status` = pendente (sem nota-pai), aplicado ou ignorado (sem efeito).
    version: 48,
    name: 'nfse_events',
    sql: `
CREATE TABLE IF NOT EXISTS nfse_events (
  id TEXT PRIMARY KEY NOT NULL,
  client_id TEXT NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  chave_nfse TEXT NOT NULL,
  dedupe_key TEXT NOT NULL,
  id_evento TEXT,
  tipo_evento TEXT,
  n_seq_evento TEXT,
  descricao TEXT,
  data_evento TEXT,
  efeito TEXT,
  status TEXT NOT NULL DEFAULT 'pendente',
  nsu TEXT,
  xml_relative_path TEXT,
  xml_sha256 TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS nfse_events_client_dedupe_unique
  ON nfse_events(client_id, dedupe_key);
CREATE INDEX IF NOT EXISTS nfse_events_client_chave_idx
  ON nfse_events(client_id, chave_nfse);
CREATE INDEX IF NOT EXISTS nfse_events_status_idx ON nfse_events(status);
`,
  },
  {
    // Eventos DF-e passam a ser absorvidos como documentos próprios: status
    // de aplicação (pendente/aplicado/ignorado), efeito comprovado, sequência
    // do evento e chave de dedupe. O documento-pai é vinculado/reaplicado
    // quando a nota chega. Aditiva e compatível com as linhas existentes.
    version: 49,
    name: 'dfe_events_absorcao',
    sql: `
ALTER TABLE dfe_events ADD COLUMN n_seq_evento TEXT;
ALTER TABLE dfe_events ADD COLUMN status TEXT NOT NULL DEFAULT 'pendente';
ALTER TABLE dfe_events ADD COLUMN efeito TEXT;
ALTER TABLE dfe_events ADD COLUMN dedupe_key TEXT;
ALTER TABLE dfe_events ADD COLUMN updated_at TEXT;
UPDATE dfe_events
   SET dedupe_key = chave_acesso || '|' || tp_evento || '|legado-' || id
 WHERE dedupe_key IS NULL;
UPDATE dfe_events SET updated_at = created_at WHERE updated_at IS NULL;
CREATE INDEX IF NOT EXISTS dfe_events_dedupe_idx ON dfe_events(dedupe_key);
CREATE INDEX IF NOT EXISTS dfe_events_status_idx ON dfe_events(status);
`,
  },
  {
    version: 50,
    name: 'clients_uf',
    sql: `
ALTER TABLE clients ADD COLUMN uf TEXT;
`,
  },
  {
    // Endereço do cliente vindo da Brasil API (ou digitado): o CEP fica só com
    // dígitos e a UF continua sendo a coluna que o DF-e usa para escolher o
    // portal estadual. Aditiva: cadastros existentes ficam com NULL.
    version: 51,
    name: 'clients_endereco',
    sql: `
ALTER TABLE clients ADD COLUMN cep TEXT;
ALTER TABLE clients ADD COLUMN logradouro TEXT;
ALTER TABLE clients ADD COLUMN numero TEXT;
ALTER TABLE clients ADD COLUMN complemento TEXT;
ALTER TABLE clients ADD COLUMN bairro TEXT;
ALTER TABLE clients ADD COLUMN municipio TEXT;
ALTER TABLE clients ADD COLUMN codigo_municipio_ibge TEXT;
`,
  },
  {
    // Fila durável da coleta de chaves de saída no SIGA, uma linha por
    // empresa+modelo+competência: retomada após crash, status por mês e
    // mês corrente parcial sem perder o que já foi coletado.
    version: 52,
    name: 'dfe_siga_competencias',
    sql: `
CREATE TABLE IF NOT EXISTS dfe_siga_competencias (
  id TEXT PRIMARY KEY NOT NULL,
  company_id TEXT NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  cnpj TEXT NOT NULL,
  modelo TEXT NOT NULL,
  competencia TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pendente',
  origem TEXT NOT NULL DEFAULT 'automatico',
  attempts INTEGER NOT NULL DEFAULT 0,
  next_retry_at TEXT,
  last_error TEXT,
  chaves INTEGER NOT NULL DEFAULT 0,
  enfileiradas INTEGER NOT NULL DEFAULT 0,
  documentadas INTEGER NOT NULL DEFAULT 0,
  locked_at TEXT,
  locked_until TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS dfe_siga_competencias_unique ON dfe_siga_competencias(company_id, modelo, competencia);
CREATE INDEX IF NOT EXISTS dfe_siga_competencias_status_idx ON dfe_siga_competencias(status, next_retry_at);
CREATE INDEX IF NOT EXISTS dfe_siga_competencias_company_idx ON dfe_siga_competencias(company_id, status);
`,
  },
  {
    // v53: orçamento de consultas por CNPJ (a SEFAZ bloqueia com 656 acima de
    // ~20 consultas/hora) e agenda durável da verificação de status das notas
    // já arquivadas (consSitNFe), uma linha por empresa+chave+ambiente.
    version: 53,
    name: 'dfe_status_checks_e_janela_consulta',
    sql: `
ALTER TABLE dfe_nsu_control ADD COLUMN janela_inicio TEXT;
ALTER TABLE dfe_nsu_control ADD COLUMN janela_count INTEGER NOT NULL DEFAULT 0;
CREATE TABLE IF NOT EXISTS dfe_status_checks (
  company_id TEXT NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  chave_acesso TEXT NOT NULL,
  ambiente TEXT NOT NULL DEFAULT 'producao',
  modelo TEXT,
  cnpj_consulta TEXT,
  situacao TEXT NOT NULL DEFAULT 'pendente',
  cstat TEXT,
  xmotivo TEXT,
  nprot TEXT,
  dh_recbto TEXT,
  ultima_consulta_at TEXT,
  proxima_consulta_at TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  locked_at TEXT,
  locked_until TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (company_id, chave_acesso, ambiente)
);
CREATE INDEX IF NOT EXISTS dfe_status_checks_agenda_idx ON dfe_status_checks(situacao, proxima_consulta_at);
CREATE INDEX IF NOT EXISTS dfe_status_checks_company_idx ON dfe_status_checks(company_id, proxima_consulta_at);
`,
  },
  {
    // v54: orçamento durável do Portal SVRS (limite por IP compartilhado entre
    // empresas/reinícios) para nunca repetir o bloqueio "múltiplas consultas".
    version: 54,
    name: 'dfe_portal_consumo',
    sql: `
CREATE TABLE IF NOT EXISTS dfe_portal_consumo (
  servico TEXT PRIMARY KEY NOT NULL,
  janela_inicio TEXT,
  janela_count INTEGER NOT NULL DEFAULT 0,
  bloqueado_ate TEXT,
  last_error TEXT,
  updated_at TEXT NOT NULL
);
`,
  },
  {
    // v55: direção na fila de competências do SIGA. Entrada (NFC-e destinada à
    // empresa) e saída do mesmo mês/modelo coexistem; linhas antigas = SAIDA.
    version: 55,
    name: 'dfe_siga_competencias_tipo_operacao',
    sql: `
ALTER TABLE dfe_siga_competencias ADD COLUMN tipo_operacao TEXT NOT NULL DEFAULT 'SAIDA';
DROP INDEX IF EXISTS dfe_siga_competencias_unique;
CREATE UNIQUE INDEX dfe_siga_competencias_unique ON dfe_siga_competencias(company_id, modelo, competencia, tipo_operacao);
CREATE INDEX IF NOT EXISTS dfe_siga_competencias_tipo_idx ON dfe_siga_competencias(company_id, tipo_operacao, status);
`,
  },
  {
    // v56: fundação do orquestrador autônomo da coleta de saída.
    // - dfe_coleta_casos: ledger único de agendamento (um caso por identidade)
    // - dfe_coleta_eventos: trilha append-only encadeada por hash
    // - dfe_erro_censo: fingerprint normalizado de todo erro desconhecido
    // - dfe_orcamentos: um contador por dimensão real (CNPJ, IP, sessão...)
    // - dfe_leases: exclusão durável por certificado/partição/empresa/caso
    version: 56,
    name: 'dfe_orquestrador_autonomo',
    sql: `
CREATE TABLE IF NOT EXISTS dfe_coleta_casos (
  id TEXT PRIMARY KEY NOT NULL,
  tipo TEXT NOT NULL CHECK (tipo IN ('chave', 'competencia')),
  company_id TEXT NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  ambiente TEXT NOT NULL DEFAULT 'producao',
  chave_acesso TEXT,
  modelo TEXT,
  competencia TEXT,
  direcao TEXT,
  identidade TEXT NOT NULL,
  estado TEXT NOT NULL DEFAULT 'novo' CHECK (estado IN (
    'novo', 'em_coleta', 'aguardando_janela', 'xml_recebido', 'ingerido',
    'conciliado', 'divergente', 'quarentena', 'recuperado', 'estacionado',
    'resolvido', 'fundido', 'cancelado'
  )),
  motivo TEXT,
  proximo_em TEXT NOT NULL,
  tentativas INTEGER NOT NULL DEFAULT 0,
  lease_token INTEGER NOT NULL DEFAULT 0,
  last_event_id INTEGER,
  versao INTEGER NOT NULL DEFAULT 0,
  criado_em TEXT NOT NULL,
  atualizado_em TEXT NOT NULL,
  CHECK (tipo <> 'chave' OR chave_acesso IS NOT NULL),
  CHECK (tipo <> 'competencia' OR (modelo IS NOT NULL AND competencia IS NOT NULL AND direcao IS NOT NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS dfe_coleta_casos_identidade_unique ON dfe_coleta_casos(identidade);
CREATE INDEX IF NOT EXISTS dfe_coleta_casos_agenda_idx ON dfe_coleta_casos(estado, proximo_em);
CREATE INDEX IF NOT EXISTS dfe_coleta_casos_company_idx ON dfe_coleta_casos(company_id, estado);

CREATE TABLE IF NOT EXISTS dfe_coleta_eventos (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  caso_id TEXT NOT NULL,
  evento_chave TEXT NOT NULL,
  agente TEXT NOT NULL,
  agente_versao TEXT NOT NULL,
  acao TEXT NOT NULL,
  desfecho TEXT NOT NULL,
  classe_erro TEXT,
  detalhe TEXT,
  hash_documento TEXT,
  chave_acesso TEXT,
  protocolo TEXT,
  correlation_id TEXT,
  session_id TEXT,
  ntp_offset_ms INTEGER,
  ocorrido_em TEXT NOT NULL,
  hash_prev TEXT NOT NULL,
  hash TEXT NOT NULL,
  UNIQUE (caso_id, evento_chave)
);
CREATE INDEX IF NOT EXISTS dfe_coleta_eventos_caso_idx ON dfe_coleta_eventos(caso_id, seq);
CREATE INDEX IF NOT EXISTS dfe_coleta_eventos_ocorrido_idx ON dfe_coleta_eventos(ocorrido_em);
CREATE TRIGGER IF NOT EXISTS dfe_coleta_eventos_no_update
BEFORE UPDATE ON dfe_coleta_eventos
BEGIN
  SELECT RAISE(ABORT, 'dfe_coleta_eventos e append-only');
END;
CREATE TRIGGER IF NOT EXISTS dfe_coleta_eventos_no_delete
BEFORE DELETE ON dfe_coleta_eventos
BEGIN
  SELECT RAISE(ABORT, 'dfe_coleta_eventos e append-only');
END;

CREATE TABLE IF NOT EXISTS dfe_erro_censo (
  fingerprint TEXT PRIMARY KEY NOT NULL,
  lane TEXT,
  endpoint TEXT,
  http_status INTEGER,
  cstat TEXT,
  classe TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'novo' CHECK (status IN ('novo', 'triado', 'regra-criada', 'descartado')),
  ocorrencias INTEGER NOT NULL DEFAULT 1,
  primeira_em TEXT NOT NULL,
  ultima_em TEXT NOT NULL,
  exemplo TEXT,
  regra_ref TEXT,
  fixture_ref TEXT,
  atualizado_em TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS dfe_erro_censo_status_idx ON dfe_erro_censo(status, ultima_em);

CREATE TABLE IF NOT EXISTS dfe_orcamentos (
  dimensao TEXT NOT NULL,
  chave TEXT NOT NULL,
  janela_inicio TEXT,
  contagem INTEGER NOT NULL DEFAULT 0,
  limite INTEGER NOT NULL,
  bloqueado_ate TEXT,
  atualizado_em TEXT NOT NULL,
  PRIMARY KEY (dimensao, chave)
);

CREATE TABLE IF NOT EXISTS dfe_leases (
  dimensao TEXT NOT NULL,
  chave TEXT NOT NULL,
  dono TEXT NOT NULL,
  token INTEGER NOT NULL DEFAULT 0,
  expires_em TEXT NOT NULL,
  heartbeat_em TEXT NOT NULL,
  PRIMARY KEY (dimensao, chave)
);
`,
  },
  // v57 - estado durável da recuperação de sessão SIGA (camadas L1-L4).
  // - fase: onde a empresa está na cascata de recuperação
  // - ciclos: falhas seguidas (define a fase e o backoff)
  // - epoca: sobe quando sai de reciclagem/estacionamento por um sucesso
  // - proxima_em: quando pode tentar de novo (sobrevive a reinício)
  {
    version: 57,
    name: 'dfe_siga_recuperacao',
    sql: `
CREATE TABLE IF NOT EXISTS dfe_siga_recuperacao (
  company_id TEXT PRIMARY KEY NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  fase TEXT NOT NULL DEFAULT 'sadio' CHECK (fase IN ('sadio', 'renovando', 'reiniciando', 'reciclando', 'estacionado')),
  motivo TEXT,
  ciclos INTEGER NOT NULL DEFAULT 0,
  epoca INTEGER NOT NULL DEFAULT 0,
  proxima_em TEXT NOT NULL,
  ultimo_sucesso_em TEXT,
  atualizado_em TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS dfe_siga_recuperacao_fase_idx ON dfe_siga_recuperacao(fase, proxima_em);
`,
  },
  // v58 - classe da falha no estado durável da recuperação SIGA. Só falha de
  // sessão/certificado escala a cascata L1-L4 (e o backoff de 5 min a 6 h);
  // contrato, throttle e captcha têm prazo próprio e NUNCA limpam a partição.
  {
    version: 58,
    name: 'dfe_siga_recuperacao_classe',
    sql: `
ALTER TABLE dfe_siga_recuperacao ADD COLUMN classe TEXT;
`,
  },
  // v59 - código público de rastreio do protocolo (AUR-XXXXXX-000).
  // O contador global dá a sequência dos 3 dígitos; registros anteriores são
  // retro-preenchidos de forma determinística (hex do rowid) para não ficarem
  // sem rastreio. O índice parcial garante unicidade sem exigir código em
  // protocolos legados hipotéticos.
  {
    version: 59,
    name: 'protocol_records_trace_code',
    sql: `
ALTER TABLE protocol_records ADD COLUMN trace_code TEXT;

CREATE TABLE IF NOT EXISTS protocol_trace_sequence (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  value INTEGER NOT NULL DEFAULT 0
);
INSERT INTO protocol_trace_sequence (id, value)
VALUES (1, IFNULL((SELECT MAX(rowid) FROM protocol_records), 0));

UPDATE protocol_records
SET trace_code = 'AUR-' || substr(printf('%06X', rowid), -6) || '-' || printf('%03d', rowid % 1000)
WHERE trace_code IS NULL;

CREATE UNIQUE INDEX IF NOT EXISTS protocol_records_trace_code_idx
  ON protocol_records(trace_code) WHERE trace_code IS NOT NULL;
`,
  },
  // v60 - certificado de evidência do reconhecimento em document_files.
  // `evidence_status` separa POLÍTICA (legacy: decisão antiga, legítima) de
  // DEFEITO (missing: documento novo sem evidência gravada). A view é a única
  // fonte da camada de análise: esquecer a exclusão passa a exigir apagar código.
  {
    version: 60,
    name: 'document_files_recognition_evidence',
    sql: `
ALTER TABLE document_files ADD COLUMN evidence_json TEXT;
ALTER TABLE document_files ADD COLUMN evidence_status TEXT;
ALTER TABLE document_files ADD COLUMN engine_version TEXT;

UPDATE document_files
SET evidence_status = 'legacy', engine_version = 'legacy'
WHERE evidence_status IS NULL;

CREATE INDEX IF NOT EXISTS doc_files_evidence_status_idx
  ON document_files(evidence_status, engine_version);

CREATE VIEW IF NOT EXISTS v_recognition_calibration AS
SELECT * FROM document_files
WHERE evidence_status = 'present'
  AND engine_version IS NOT NULL
  AND engine_version <> 'legacy'
  AND evidence_json IS NOT NULL;
`,
  },
  // v61 - fila de auditoria dos aceitos. O sorteio é determinístico e acontece
  // no evento de protocolo; a linha guarda a taxa usada para o estimador IPW.
  {
    version: 61,
    name: 'protocol_audits',
    sql: `
CREATE TABLE IF NOT EXISTS protocol_audits (
  id TEXT PRIMARY KEY NOT NULL,
  file_id TEXT NOT NULL UNIQUE REFERENCES document_files(id) ON DELETE CASCADE,
  trace_code TEXT,
  engine_version TEXT,
  sample_rate REAL NOT NULL,
  sample_hash TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'accepted', 'corrected', 'rejected', 'skipped')),
  reviewer_id TEXT,
  reviewed_at TEXT,
  notes TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS protocol_audits_status_idx
  ON protocol_audits(status, created_at);
`,
  },
  // v62 - telemetria do motor lexical em shadow/advisory. Só IDs, escores e
  // âncoras casadas; nunca texto do documento.
  {
    version: 62,
    name: 'recognition_runs',
    sql: `
CREATE TABLE IF NOT EXISTS recognition_runs (
  id TEXT PRIMARY KEY NOT NULL,
  mode TEXT NOT NULL CHECK (mode IN ('shadow', 'advisory')),
  staging_path TEXT NOT NULL,
  suggested_json TEXT,
  took_ms INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS recognition_runs_created_idx ON recognition_runs(created_at);
`,
  },
  // v63 - ground truth das decisões humanas do reconhecimento. Alimenta o
  // CaseIndex (recuperação exata e por similaridade) e a calibração futura.
  {
    version: 63,
    name: 'recognition_labels',
    sql: `
CREATE TABLE IF NOT EXISTS recognition_labels (
  id TEXT PRIMARY KEY NOT NULL,
  file_id TEXT NOT NULL REFERENCES document_files(id) ON DELETE CASCADE,
  layout_signature TEXT,
  client_id TEXT,
  obligation_id TEXT,
  competence INTEGER,
  template_id TEXT,
  predicted_json TEXT,
  decision TEXT NOT NULL CHECK (decision IN ('accepted', 'corrected', 'rejected')),
  accepted_fields_json TEXT,
  corrected_fields_json TEXT,
  reasons_json TEXT,
  anchor_names_json TEXT,
  actor_id TEXT,
  evidence_snapshot_json TEXT,
  sampled INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS recognition_labels_decision_idx
  ON recognition_labels(decision, created_at);
CREATE INDEX IF NOT EXISTS recognition_labels_layout_idx
  ON recognition_labels(layout_signature, client_id, competence);
`,
  },
  // v64 - histórico de receitas por cliente/competência/fonte e as opções de
  // coleta no molde. Retificações atualizam o mês e guardam valor anterior +
  // diferença; a importação é idempotente por documento.
  {
    version: 64,
    name: 'client_revenue_history',
    sql: `
CREATE TABLE IF NOT EXISTS client_revenue_history (
  id TEXT PRIMARY KEY NOT NULL,
  client_id TEXT NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  obligation_id TEXT REFERENCES obligations(id) ON DELETE SET NULL,
  competence TEXT NOT NULL,
  source TEXT NOT NULL CHECK (source IN ('pgdas', 'ecf', 'outros')),
  value_centavos INTEGER NOT NULL,
  previous_value_centavos INTEGER,
  delta_centavos INTEGER NOT NULL DEFAULT 0,
  document_file_id TEXT REFERENCES document_files(id) ON DELETE SET NULL,
  document_sha256 TEXT,
  retificadora INTEGER NOT NULL DEFAULT 0,
  declared_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS client_revenue_history_unique
  ON client_revenue_history(client_id, competence, source);
CREATE INDEX IF NOT EXISTS client_revenue_history_client_idx
  ON client_revenue_history(client_id, competence);

CREATE TABLE IF NOT EXISTS client_revenue_imports (
  id TEXT PRIMARY KEY NOT NULL,
  document_file_id TEXT REFERENCES document_files(id) ON DELETE SET NULL,
  document_sha256 TEXT NOT NULL,
  source TEXT NOT NULL,
  months_json TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS client_revenue_imports_unique
  ON client_revenue_imports(document_sha256, source);

ALTER TABLE document_templates ADD COLUMN revenue_collection_enabled INTEGER NOT NULL DEFAULT 0;
ALTER TABLE document_templates ADD COLUMN revenue_collection_sources_json TEXT;
`,
  },
  // v65 - rótulo livre da fonte de faturamento (o usuário não fica preso a
  // PGDAS/ECF) e preservação desse rótulo no histórico e na importação.
  {
    version: 65,
    name: 'revenue_source_label',
    sql: `
ALTER TABLE document_templates ADD COLUMN revenue_source_label TEXT;
ALTER TABLE client_revenue_history ADD COLUMN source_label TEXT;
ALTER TABLE client_revenue_imports ADD COLUMN source_label TEXT;
`,
  },
  // v66 - conta "somente envio": sem IMAP, o envio continua e o sync é pulado.
  {
    version: 66,
    name: 'email_receive_enabled',
    sql: `
ALTER TABLE email_accounts ADD COLUMN receive_enabled INTEGER NOT NULL DEFAULT 1;
`,
  },
  // v67 - contador ÚNICO do SVRS: o orçamento durável (`dfe_orcamentos`,
  // dimensão svrs por IP) passa a ser a única fonte de verdade. O motivo do
  // último erro ganha coluna e o conteúdo da tabela legada `dfe_portal_consumo`
  // é copiado para o bucket conservador `desconhecido`, de onde o primeiro uso
  // do IP real o adota. A tabela legada NÃO é apagada (histórico).
  {
    version: 67,
    name: 'svrs_contador_unico',
    sql: `
ALTER TABLE dfe_orcamentos ADD COLUMN ultimo_erro TEXT;

INSERT INTO dfe_orcamentos
  (dimensao, chave, janela_inicio, contagem, limite, bloqueado_ate, atualizado_em, ultimo_erro)
SELECT 'svrs', 'desconhecido', janela_inicio, janela_count, 10, bloqueado_ate, updated_at, last_error
  FROM dfe_portal_consumo
 WHERE servico = 'svrs-download-xml'
   AND NOT EXISTS (
     SELECT 1 FROM dfe_orcamentos
      WHERE dimensao = 'svrs' AND chave = 'desconhecido'
   );
`,
  },
  // v68 - histórico append-only por tentativa das filas fiscais. Os contadores
  // atuais (attempts) continuam nas filas; esta tabela guarda a trilha de cada
  // transição (enfileirado/reivindicado/liberado/recuperado/migrado) e é
  // imutável por trigger: nada de UPDATE nem DELETE.
  {
    version: 68,
    name: 'dfe_fila_tentativas',
    sql: `
CREATE TABLE IF NOT EXISTS dfe_fila_tentativas (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  fila TEXT NOT NULL,
  job_id TEXT NOT NULL,
  company_id TEXT,
  chave_acesso TEXT,
  evento TEXT NOT NULL,
  status_anterior TEXT,
  status_novo TEXT,
  tentativa INTEGER,
  motivo TEXT,
  em TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS dfe_fila_tentativas_job_idx
  ON dfe_fila_tentativas(fila, job_id, seq);
CREATE INDEX IF NOT EXISTS dfe_fila_tentativas_em_idx
  ON dfe_fila_tentativas(em);

CREATE TRIGGER IF NOT EXISTS dfe_fila_tentativas_no_update
BEFORE UPDATE ON dfe_fila_tentativas
BEGIN
  SELECT RAISE(ABORT, 'dfe_fila_tentativas e append-only');
END;

CREATE TRIGGER IF NOT EXISTS dfe_fila_tentativas_no_delete
BEFORE DELETE ON dfe_fila_tentativas
BEGIN
  SELECT RAISE(ABORT, 'dfe_fila_tentativas e append-only');
END;
`,
  },
  // v69 - captcha com dono: os jobs em `captcha` viram `requer-humano` com
  // motivo e próxima verificação preservados. A história é registrada ANTES
  // do UPDATE, linha por linha, sem apagar nada. O status antigo continua
  // aceito na entrada (release normaliza), mas nunca volta à fila automática.
  {
    version: 69,
    name: 'portal_requer_humano',
    sql: `
INSERT INTO dfe_fila_tentativas
  (fila, job_id, company_id, chave_acesso, evento, status_anterior, status_novo, tentativa, motivo, em)
SELECT 'portal', id, company_id, chave_acesso, 'migrado', 'captcha', 'requer-humano',
       attempts,
       COALESCE(last_error, 'captcha no portal: intervencao humana'),
       strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
  FROM dfe_portal_jobs
 WHERE status = 'captcha';

UPDATE dfe_portal_jobs
   SET status = 'requer-humano',
       last_error = COALESCE(last_error, 'captcha no portal: intervencao humana'),
       next_retry_at = COALESCE(
         next_retry_at,
         strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '+24 hours')
       ),
       locked_at = NULL,
       locked_until = NULL,
       updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
 WHERE status = 'captcha';
`,
  },
  // v70 - write-once do ESTADO dos casos terminais: um caso
  // resolvido/fundido/cancelado não muda mais de estado. Complementa a máquina
  // de estados da aplicação no nível do banco (defesa em profundidade). Escritas
  // de metadados (ex.: last_event_id) continuam permitidas, e o DELETE via
  // cascade da empresa não é bloqueado para não quebrar a exclusão do cliente.
  {
    version: 70,
    name: 'dfe_coleta_casos_terminal_write_once',
    sql: `
CREATE TRIGGER IF NOT EXISTS dfe_coleta_casos_terminal_no_transicao
BEFORE UPDATE ON dfe_coleta_casos
WHEN OLD.estado IN ('resolvido', 'fundido', 'cancelado')
  AND NEW.estado IS NOT OLD.estado
BEGIN
  SELECT RAISE(ABORT, 'dfe_coleta_casos: estado terminal e write-once');
END;
`,
  },
  // v71 - ambiente na identidade de dfe_documents e dfe_chave_jobs: a mesma
  // chave pode existir em produção e homologação sem uma sobrescrever a outra.
  // Toda linha existente é produção (o app só coletou produção até aqui).
  {
    version: 71,
    name: 'dfe_documents_chave_jobs_ambiente',
    sql: `
ALTER TABLE dfe_documents ADD COLUMN ambiente TEXT NOT NULL DEFAULT 'producao';
DROP INDEX IF EXISTS dfe_documents_company_chave_unique;
CREATE UNIQUE INDEX IF NOT EXISTS dfe_documents_company_chave_ambiente_unique
  ON dfe_documents(company_id, chave_acesso, ambiente);

ALTER TABLE dfe_chave_jobs ADD COLUMN ambiente TEXT NOT NULL DEFAULT 'producao';
DROP INDEX IF EXISTS dfe_chave_jobs_company_chave_unique;
CREATE UNIQUE INDEX IF NOT EXISTS dfe_chave_jobs_company_chave_ambiente_unique
  ON dfe_chave_jobs(company_id, chave_acesso, ambiente);
`,
  },
  // v72 - escalonamento persistente do bloqueio do Portal SVRS: o último
  // bloqueio registrado (mesmo expirado) e o contador de recusas consecutivas
  // fazem a próxima recusa escalar 1h -> 2h -> 4h -> 6h (teto), em vez de
  // reiniciar sempre em 1h.
  {
    version: 72,
    name: 'orcamentos_bloqueio_svrs_escalonamento',
    sql: `
ALTER TABLE dfe_orcamentos ADD COLUMN ultimo_bloqueio_ate TEXT;
ALTER TABLE dfe_orcamentos ADD COLUMN recusas INTEGER NOT NULL DEFAULT 0;
`,
  },
  // v73 - sócio multiempresa + histórico de desvinculado + conflitos da
  // migração de pasta: um CPF pode ser sócio de várias empresas; desvincular
  // marca `unlinked_at` (nada é apagado); conflitos de arquivo aguardam
  // decisão do operador em `partner_folder_conflicts`.
  {
    version: 73,
    name: 'socio_multiempresa_historico_conflitos',
    sql: `
ALTER TABLE client_partners ADD COLUMN unlinked_at TEXT;
DROP INDEX IF EXISTS client_partners_partner_unique;
CREATE TABLE IF NOT EXISTS partner_folder_conflicts (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  partner_id TEXT NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  relative_path TEXT NOT NULL,
  file_name TEXT NOT NULL,
  source_size_bytes INTEGER NOT NULL,
  target_size_bytes INTEGER NOT NULL,
  source_sha256 TEXT NOT NULL,
  target_sha256 TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  resolution TEXT,
  resolved_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS partner_folder_conflicts_company_idx ON partner_folder_conflicts(company_id);
CREATE INDEX IF NOT EXISTS partner_folder_conflicts_status_idx ON partner_folder_conflicts(status);
`,
  },
]
