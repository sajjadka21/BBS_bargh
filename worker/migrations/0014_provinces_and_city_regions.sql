-- Province catalog and province-aware managed cities.

CREATE TABLE IF NOT EXISTS provinces (
    province_key TEXT PRIMARY KEY,
    province_label TEXT NOT NULL UNIQUE,
    is_active INTEGER NOT NULL DEFAULT 1
        CHECK (is_active IN (0, 1)),
    display_order INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

INSERT INTO provinces (
    province_key,
    province_label,
    is_active,
    display_order
)
VALUES (
    'mazandaran',
    'مازندران',
    1,
    10
)
ON CONFLICT(province_key) DO UPDATE SET
    province_label = excluded.province_label,
    is_active = 1,
    updated_at = CURRENT_TIMESTAMP;

-- Rebuild managed_cities so city labels are unique inside a province,
-- rather than globally across the whole country.

CREATE TABLE managed_cities_v2 (
    city_key TEXT PRIMARY KEY,
    province_key TEXT NOT NULL DEFAULT 'mazandaran',
    city_label TEXT NOT NULL,
    is_active INTEGER NOT NULL DEFAULT 1
        CHECK (is_active IN (0, 1)),
    discovery_status TEXT NOT NULL DEFAULT 'ready',
    discovery_requested_at TEXT,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,

    UNIQUE (province_key, city_label),

    FOREIGN KEY (province_key)
        REFERENCES provinces(province_key)
);

INSERT INTO managed_cities_v2 (
    city_key,
    province_key,
    city_label,
    is_active,
    discovery_status,
    discovery_requested_at,
    created_at,
    updated_at
)
SELECT
    city_key,
    'mazandaran',
    city_label,
    is_active,
    discovery_status,
    discovery_requested_at,
    created_at,
    updated_at
FROM managed_cities;

DROP TABLE managed_cities;

ALTER TABLE managed_cities_v2
    RENAME TO managed_cities;

CREATE INDEX IF NOT EXISTS idx_managed_cities_active
    ON managed_cities (
        is_active,
        province_key,
        city_label
    );

CREATE INDEX IF NOT EXISTS idx_managed_cities_province
    ON managed_cities (
        province_key,
        is_active,
        city_label
    );


-- Seed approved Mazandaran counties missing from historical migrations.
-- The first six cities are already created by migrations 0003 and 0007.
-- INSERT OR IGNORE keeps existing remote records unchanged.

INSERT OR IGNORE INTO managed_cities (
    city_key,
    province_key,
    city_label,
    is_active,
    discovery_status
)
VALUES
    (
        'city_0337f49cdc9e',
        'mazandaran',
        'جویبار',
        1,
        'ready'
    ),
    (
        'city_9e28de547084',
        'mazandaran',
        'سوادکوه',
        1,
        'ready'
    ),
    (
        'city_f5ce459b654e',
        'mazandaran',
        'سوادکوه شمالی',
        1,
        'ready'
    ),
    (
        'city_7e52851d7351',
        'mazandaran',
        'سیمرغ',
        1,
        'ready'
    ),
    (
        'city_1e7f7a36fd69',
        'mazandaran',
        'فریدونکنار',
        1,
        'ready'
    ),
    (
        'city_cfe823a17e81',
        'mazandaran',
        'میاندرود',
        1,
        'ready'
    ),
    (
        'city_e6d79fe65f1b',
        'mazandaran',
        'نکا',
        1,
        'ready'
    ),
    (
        'city_596f0d6542bd',
        'mazandaran',
        'گلوگاه',
        1,
        'ready'
    );

INSERT INTO city_sources (
    logical_city_key,
    logical_city_label,
    source_city_id,
    source_city_label,
    is_active
)
VALUES
    (
        'city_0337f49cdc9e',
        'جویبار',
        51,
        NULL,
        1
    ),
    (
        'city_0337f49cdc9e',
        'جویبار',
        52,
        NULL,
        1
    ),
    (
        'city_9e28de547084',
        'سوادکوه',
        42,
        NULL,
        1
    ),
    (
        'city_9e28de547084',
        'سوادکوه',
        44,
        NULL,
        1
    ),
    (
        'city_9e28de547084',
        'سوادکوه',
        46,
        NULL,
        1
    ),
    (
        'city_f5ce459b654e',
        'سوادکوه شمالی',
        43,
        NULL,
        1
    ),
    (
        'city_7e52851d7351',
        'سیمرغ',
        33,
        NULL,
        1
    ),
    (
        'city_1e7f7a36fd69',
        'فریدونکنار',
        86,
        NULL,
        1
    ),
    (
        'city_cfe823a17e81',
        'میاندرود',
        7,
        NULL,
        1
    ),
    (
        'city_e6d79fe65f1b',
        'نکا',
        14,
        NULL,
        1
    ),
    (
        'city_e6d79fe65f1b',
        'نکا',
        84,
        NULL,
        1
    ),
    (
        'city_596f0d6542bd',
        'گلوگاه',
        21,
        NULL,
        1
    )
ON CONFLICT(
    logical_city_key,
    source_city_id
)
DO UPDATE SET
    logical_city_label =
        excluded.logical_city_label,
    source_city_label =
        excluded.source_city_label,
    is_active = 1,
    updated_at = CURRENT_TIMESTAMP;

-- Current Maztozi discoveries belong to Mazandaran.
-- Later providers and bill regions may select another province.

ALTER TABLE admin_flows
    ADD COLUMN province_key TEXT NOT NULL DEFAULT 'mazandaran';

ALTER TABLE city_source_proposals
    ADD COLUMN province_key TEXT NOT NULL DEFAULT 'mazandaran';

CREATE INDEX IF NOT EXISTS idx_city_source_proposals_province
    ON city_source_proposals (
        province_key,
        status,
        created_at
    );