CREATE EXTENSION IF NOT EXISTS btree_gist;

CREATE TABLE tenants (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id text NOT NULL UNIQUE REFERENCES "user"(id),
  name text NOT NULL CHECK (length(name) BETWEEN 2 AND 100),
  description text NOT NULL DEFAULT '',
  phone text NOT NULL DEFAULT '',
  trial_ends_at timestamptz NOT NULL,
  subscription_ends_at timestamptz,
  merchant_id text,
  merchant_key_encrypted text,
  demo boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE profiles (
  user_id text PRIMARY KEY REFERENCES "user"(id),
  phone text NOT NULL DEFAULT ''
);
CREATE TABLE branches (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  name text NOT NULL,
  address text NOT NULL,
  city text NOT NULL,
  latitude numeric(9,6) CHECK (latitude BETWEEN -90 AND 90),
  longitude numeric(9,6) CHECK (longitude BETWEEN -180 AND 180),
  image_url text NOT NULL DEFAULT '',
  timezone text NOT NULL DEFAULT 'Asia/Jakarta' CHECK (timezone IN ('Asia/Jakarta','Asia/Makassar','Asia/Jayapura')),
  opens integer NOT NULL DEFAULT 540 CHECK (opens BETWEEN 0 AND 1425),
  closes integer NOT NULL DEFAULT 1260 CHECK (closes BETWEEN 15 AND 1440),
  closed_days integer[] NOT NULL DEFAULT '{}',
  active boolean NOT NULL DEFAULT true,
  UNIQUE(id, tenant_id), CHECK (closes > opens),
  CHECK (closed_days <@ ARRAY[0,1,2,3,4,5,6])
);
CREATE INDEX branches_tenant ON branches(tenant_id);
CREATE TABLE services (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  name text NOT NULL,
  description text NOT NULL DEFAULT '',
  price integer NOT NULL CHECK (price BETWEEN 1000 AND 10000000),
  duration integer NOT NULL CHECK (duration BETWEEN 15 AND 240 AND duration % 15 = 0),
  active boolean NOT NULL DEFAULT true,
  UNIQUE(id, tenant_id)
);
CREATE INDEX services_tenant ON services(tenant_id);
CREATE TABLE barbers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  branch_id uuid NOT NULL,
  name text NOT NULL,
  specialty text NOT NULL DEFAULT '',
  active boolean NOT NULL DEFAULT true,
  off_days integer[] NOT NULL DEFAULT '{}',
  UNIQUE(id, tenant_id, branch_id),
  FOREIGN KEY (branch_id, tenant_id) REFERENCES branches(id, tenant_id),
  CHECK (off_days <@ ARRAY[0,1,2,3,4,5,6])
);
CREATE INDEX barbers_branch ON barbers(branch_id, tenant_id);
CREATE TABLE bookings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  branch_id uuid NOT NULL,
  barber_id uuid NOT NULL,
  service_id uuid NOT NULL,
  customer_id text NOT NULL REFERENCES "user"(id),
  starts_at timestamptz NOT NULL,
  ends_at timestamptz NOT NULL,
  service_name text NOT NULL,
  amount integer NOT NULL CHECK (amount BETWEEN 1000 AND 10000000),
  status text NOT NULL DEFAULT 'requested' CHECK (status IN ('requested','awaiting_payment','confirmed','completed','cancelled','expired','payment_review')),
  payment_status text NOT NULL DEFAULT 'unpaid' CHECK (payment_status IN ('unpaid','paid','refunded','partial_refund','reversed')),
  hold_until timestamptz,
  note text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(id, tenant_id, customer_id),
  FOREIGN KEY (branch_id, tenant_id) REFERENCES branches(id, tenant_id),
  FOREIGN KEY (service_id, tenant_id) REFERENCES services(id, tenant_id),
  FOREIGN KEY (barber_id, tenant_id, branch_id) REFERENCES barbers(id, tenant_id, branch_id),
  CHECK (ends_at > starts_at),
  EXCLUDE USING gist (barber_id WITH =, tstzrange(starts_at, ends_at, '[)') WITH &&)
    WHERE (status IN ('requested','awaiting_payment','confirmed','completed'))
);
CREATE INDEX bookings_tenant ON bookings(tenant_id, starts_at DESC);
CREATE INDEX bookings_customer ON bookings(customer_id, created_at DESC);
CREATE INDEX bookings_expiration ON bookings(hold_until) WHERE status IN ('requested','awaiting_payment');
CREATE TABLE reviews (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  booking_id uuid NOT NULL UNIQUE,
  tenant_id uuid NOT NULL,
  customer_id text NOT NULL,
  rating integer NOT NULL CHECK (rating BETWEEN 1 AND 5),
  comment text NOT NULL,
  reply text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (booking_id, tenant_id, customer_id) REFERENCES bookings(id, tenant_id, customer_id)
);
CREATE INDEX reviews_tenant ON reviews(tenant_id, created_at DESC);
CREATE TABLE messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  customer_id text NOT NULL REFERENCES "user"(id),
  sender_id text NOT NULL REFERENCES "user"(id),
  body text NOT NULL CHECK (length(body) BETWEEN 1 AND 2000),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX messages_thread ON messages(tenant_id, customer_id, created_at);
CREATE INDEX messages_customer ON messages(customer_id, created_at);
CREATE TABLE payments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  booking_id uuid REFERENCES bookings(id),
  payer_id text NOT NULL REFERENCES "user"(id),
  kind text NOT NULL CHECK (kind IN ('booking','subscription')),
  amount integer NOT NULL CHECK (amount > 0),
  merchant_id text NOT NULL,
  credential_encrypted text NOT NULL,
  status text NOT NULL DEFAULT 'creating',
  redirect_url text,
  gateway_status text,
  paid_at timestamptz,
  entitlement_applied boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((kind = 'booking' AND booking_id IS NOT NULL) OR (kind = 'subscription' AND booking_id IS NULL))
);
CREATE INDEX payments_tenant ON payments(tenant_id, created_at DESC);
CREATE INDEX payments_booking ON payments(booking_id);
CREATE INDEX payments_payer ON payments(payer_id);
CREATE UNIQUE INDEX payments_active_booking ON payments(booking_id) WHERE kind='booking' AND status IN ('creating','pending','paid');
CREATE UNIQUE INDEX payments_active_subscription ON payments(tenant_id) WHERE kind='subscription' AND status IN ('creating','pending');
CREATE TABLE subscription_grants (
  payment_id uuid PRIMARY KEY REFERENCES payments(id),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  days integer NOT NULL CHECK (days > 0),
  revoked boolean NOT NULL DEFAULT false,
  starts_at timestamptz NOT NULL,
  ends_at timestamptz NOT NULL
);
CREATE INDEX subscription_grants_tenant ON subscription_grants(tenant_id);
CREATE TABLE audit_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tenant_id uuid REFERENCES tenants(id),
  actor_id text REFERENCES "user"(id),
  action text NOT NULL,
  entity_id text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX audit_tenant ON audit_events(tenant_id, created_at DESC);
