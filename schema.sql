-- All money is stored as whole cents. Every business record carries company_id,
-- and composite foreign keys stop a record pointing at another company or project.

CREATE TABLE IF NOT EXISTS companies (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY,
  company_id INTEGER NOT NULL REFERENCES companies(id),
  email TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  access TEXT NOT NULL CHECK (access IN ('admin','manager','viewer'))
);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL
);

-- One-time links for choosing a new password. Only a hash of the link's code is stored.
CREATE TABLE IF NOT EXISTS password_resets (
  token_hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS projects (
  id INTEGER PRIMARY KEY,
  company_id INTEGER NOT NULL REFERENCES companies(id),
  code TEXT NOT NULL,
  name TEXT NOT NULL,
  client TEXT NOT NULL DEFAULT '',
  role TEXT NOT NULL CHECK (role IN ('general_contractor','subcontractor','manager','design')),
  status TEXT NOT NULL CHECK (status IN ('active','on_hold','complete')),
  currency TEXT NOT NULL,
  contract_value INTEGER NOT NULL,
  location TEXT NOT NULL DEFAULT '',
  award_year INTEGER,
  parent_id INTEGER REFERENCES projects(id),  -- set when this is one contract inside a main project
  UNIQUE (company_id, code),
  UNIQUE (id, company_id)
);

CREATE TABLE IF NOT EXISTS lines (
  id INTEGER PRIMARY KEY,
  company_id INTEGER NOT NULL,
  project_id INTEGER NOT NULL,
  code TEXT NOT NULL,
  name TEXT NOT NULL,
  category TEXT NOT NULL CHECK (category IN ('labor','material','equipment','subcontract','other')),
  budget INTEGER NOT NULL,
  remaining INTEGER,  -- manual estimate of cost not yet committed; NULL = use the unspent budget
  UNIQUE (project_id, code),
  UNIQUE (id, project_id),
  FOREIGN KEY (project_id, company_id) REFERENCES projects(id, company_id)
);

CREATE TABLE IF NOT EXISTS changes (
  id INTEGER PRIMARY KEY,
  company_id INTEGER NOT NULL,
  project_id INTEGER NOT NULL,
  line_id INTEGER,
  number TEXT NOT NULL,
  title TEXT NOT NULL,
  date TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending','approved','rejected')),
  revenue INTEGER NOT NULL,
  cost INTEGER NOT NULL,
  UNIQUE (project_id, number),
  FOREIGN KEY (project_id, company_id) REFERENCES projects(id, company_id),
  FOREIGN KEY (line_id, project_id) REFERENCES lines(id, project_id)
);

CREATE TABLE IF NOT EXISTS commitments (
  id INTEGER PRIMARY KEY,
  company_id INTEGER NOT NULL,
  project_id INTEGER NOT NULL,
  line_id INTEGER NOT NULL,
  number TEXT NOT NULL,
  vendor TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('purchase_order','subcontract','allowance')),
  date TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('draft','approved','closed')),
  amount INTEGER NOT NULL CHECK (amount >= 0),
  UNIQUE (project_id, number),
  UNIQUE (id, line_id, project_id),
  FOREIGN KEY (project_id, company_id) REFERENCES projects(id, company_id),
  FOREIGN KEY (line_id, project_id) REFERENCES lines(id, project_id)
);

CREATE TABLE IF NOT EXISTS accounts (
  id INTEGER PRIMARY KEY,
  company_id INTEGER NOT NULL REFERENCES companies(id),
  name TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('bank','cash','ewallet')),
  currency TEXT NOT NULL,
  opening_date TEXT NOT NULL,
  opening_balance INTEGER NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('active','closed')),
  statement_date TEXT,  -- last check against a bank statement or cash count
  statement_balance INTEGER,
  UNIQUE (company_id, name),
  UNIQUE (id, company_id)
);

CREATE TABLE IF NOT EXISTS costs (
  id INTEGER PRIMARY KEY,
  company_id INTEGER NOT NULL,
  project_id INTEGER NOT NULL,
  line_id INTEGER NOT NULL,
  commitment_id INTEGER,
  date TEXT NOT NULL,
  vendor TEXT NOT NULL DEFAULT '',
  reference TEXT NOT NULL DEFAULT '',
  description TEXT NOT NULL DEFAULT '',
  amount INTEGER NOT NULL,  -- negative = credit
  account_id INTEGER REFERENCES accounts(id),  -- NULL = not paid yet
  paid_on TEXT,
  FOREIGN KEY (project_id, company_id) REFERENCES projects(id, company_id),
  FOREIGN KEY (line_id, project_id) REFERENCES lines(id, project_id),
  FOREIGN KEY (commitment_id, line_id, project_id) REFERENCES commitments(id, line_id, project_id)
);

-- Progress billings sent to the client. Retention is kept back by the client until released.
CREATE TABLE IF NOT EXISTS billings (
  id INTEGER PRIMARY KEY,
  company_id INTEGER NOT NULL,
  project_id INTEGER NOT NULL,
  number TEXT NOT NULL,
  date TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL CHECK (status IN ('draft','submitted','approved')),
  work INTEGER NOT NULL CHECK (work >= 0),
  retention_rate INTEGER NOT NULL CHECK (retention_rate BETWEEN 0 AND 10000),  -- 10% = 1000
  released INTEGER NOT NULL CHECK (released >= 0),
  deductions INTEGER NOT NULL DEFAULT 0 CHECK (deductions >= 0),
  received INTEGER NOT NULL DEFAULT 0 CHECK (received >= 0),  -- no longer used; see payments
  UNIQUE (project_id, number),
  FOREIGN KEY (project_id, company_id) REFERENCES projects(id, company_id)
);

-- Money received from clients. A payment without a billing is an advance or a direct payment.
CREATE TABLE IF NOT EXISTS payments (
  id INTEGER PRIMARY KEY,
  company_id INTEGER NOT NULL,
  project_id INTEGER NOT NULL,
  billing_id INTEGER,
  account_id INTEGER,  -- NULL only for amounts recorded before accounts existed
  date TEXT NOT NULL,
  party TEXT NOT NULL DEFAULT '',
  reference TEXT NOT NULL DEFAULT '',
  description TEXT NOT NULL DEFAULT '',
  amount INTEGER NOT NULL CHECK (amount > 0),
  FOREIGN KEY (project_id, company_id) REFERENCES projects(id, company_id),
  FOREIGN KEY (billing_id, project_id) REFERENCES billings(id, project_id),
  FOREIGN KEY (account_id, company_id) REFERENCES accounts(id, company_id)
);

-- Transfers between accounts or projects, loans, and money that belongs to no project.
CREATE TABLE IF NOT EXISTS moves (
  id INTEGER PRIMARY KEY,
  company_id INTEGER NOT NULL REFERENCES companies(id),
  kind TEXT NOT NULL CHECK (kind IN ('transfer','loan_in','loan_out','other_in','other_out')),
  date TEXT NOT NULL,
  account_id INTEGER NOT NULL,
  to_account_id INTEGER,
  project_id INTEGER,  -- NULL = the company's own money
  to_project_id INTEGER,
  party TEXT NOT NULL DEFAULT '',
  reference TEXT NOT NULL DEFAULT '',
  description TEXT NOT NULL DEFAULT '',
  amount INTEGER NOT NULL CHECK (amount > 0),
  FOREIGN KEY (account_id, company_id) REFERENCES accounts(id, company_id),
  FOREIGN KEY (to_account_id, company_id) REFERENCES accounts(id, company_id),
  FOREIGN KEY (project_id, company_id) REFERENCES projects(id, company_id),
  FOREIGN KEY (to_project_id, company_id) REFERENCES projects(id, company_id)
);

CREATE TABLE IF NOT EXISTS audit (
  id INTEGER PRIMARY KEY,
  company_id INTEGER NOT NULL REFERENCES companies(id),
  project_id INTEGER,
  user_name TEXT NOT NULL,
  at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  action TEXT NOT NULL,
  entity TEXT NOT NULL,
  entity_id INTEGER NOT NULL,
  before TEXT,
  after TEXT
);

CREATE INDEX IF NOT EXISTS costs_project ON costs(project_id, date);
CREATE INDEX IF NOT EXISTS costs_line ON costs(line_id);
CREATE UNIQUE INDEX IF NOT EXISTS billings_key ON billings(id, project_id);
CREATE INDEX IF NOT EXISTS payments_project ON payments(project_id);
CREATE INDEX IF NOT EXISTS moves_company ON moves(company_id, date);
CREATE INDEX IF NOT EXISTS audit_project ON audit(project_id, id);
