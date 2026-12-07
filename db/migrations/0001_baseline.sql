CREATE SCHEMA gpc_production;

CREATE TABLE gpc_production.gpc_app_mode (
    id integer NOT NULL,
    production integer NOT NULL
);

CREATE TABLE gpc_production.gpc_data (
    id integer NOT NULL,
    version integer NOT NULL,
    state text NOT NULL
);

CREATE TABLE gpc_production.gpc_passwords (
    user_id text NOT NULL,
    credential text NOT NULL
);

CREATE TABLE gpc_production.gpc_sessions (
    token text NOT NULL,
    user_id text NOT NULL,
    expires bigint NOT NULL
);

CREATE TABLE gpc_production.gpc_users (
    id text NOT NULL,
    name text NOT NULL,
    email text NOT NULL,
    role text NOT NULL,
    password_hash text NOT NULL,
    CONSTRAINT gpc_users_role_check CHECK ((role = ANY (ARRAY['Admin'::text, 'Elder'::text, 'Staff'::text])))
);

ALTER TABLE ONLY gpc_production.gpc_app_mode
    ADD CONSTRAINT gpc_app_mode_pkey PRIMARY KEY (id);

ALTER TABLE ONLY gpc_production.gpc_data
    ADD CONSTRAINT gpc_data_pkey PRIMARY KEY (id);

ALTER TABLE ONLY gpc_production.gpc_passwords
    ADD CONSTRAINT gpc_passwords_pkey PRIMARY KEY (user_id);

ALTER TABLE ONLY gpc_production.gpc_sessions
    ADD CONSTRAINT gpc_sessions_pkey PRIMARY KEY (token);

ALTER TABLE ONLY gpc_production.gpc_users
    ADD CONSTRAINT gpc_users_email_key UNIQUE (email);

ALTER TABLE ONLY gpc_production.gpc_users
    ADD CONSTRAINT gpc_users_pkey PRIMARY KEY (id);

