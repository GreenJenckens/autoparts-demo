-- 0041_markup14_profiles: единая розничная наценка CRM 14% к закупке
-- (markup_bp = 1400), без фиксированной надбавки (fixed_kopecks = 0) и без
-- коммерческого округления (rounding = 'none', half-up до копейки).
--
-- Меняются только активные ценовые профили (active = true), у которых
-- фактические параметры отличаются от целевых. Архивные профили (active = false)
-- и исторические поиски/офферы/заказы не переписываются: retail в проценке
-- вычисляется при чтении по текущему профилю.
--
-- Для каждого изменённого профиля пишутся:
--   * price_profile_history (before/after в формате profileSnapshot, actor_user_id = NULL —
--     системная миграция без конкретного пользователя);
--   * audit_log (catalog.profile_updated, actor_user_id = NULL, metadata с reason миграции).
--
-- Затем синхронизируется pin версии ценового профиля в avito_export_profiles.definition
-- (priceProfileVersion) для всех Avito-профилей, привязанных к активному ценовому профилю,
-- у которых pin отличается от актуальной версии: иначе генерация упадёт с VERSION_CONFLICT.
-- Остальные поля definition сохраняются (jsonb_set меняет только ключ priceProfileVersion).
-- Заодно увеличивается version самого Avito-профиля и пишется avito.profile_updated
-- (как при обычном обновлении definition через API, actor_user_id = NULL).
--
-- Идемпотентность: повторный запуск не находит отличий и не делает ни одной записи.
-- Drizzle выполняет файл одной транзакцией (statement-breakpoint делит на два запроса).
WITH old AS (
	SELECT
		"id",
		"company_id",
		"name",
		"markup_bp",
		"fixed_kopecks",
		"rounding",
		"is_default",
		"active",
		"version"
	FROM "price_profiles"
	WHERE "active" = true
		AND (
			"markup_bp" IS DISTINCT FROM 1400
			OR "fixed_kopecks" IS DISTINCT FROM 0
			OR "rounding" IS DISTINCT FROM 'none'
		)
),
updated AS (
	UPDATE "price_profiles" AS p
	SET
		"markup_bp" = 1400,
		"fixed_kopecks" = 0,
		"rounding" = 'none',
		"version" = p."version" + 1,
		"updated_at" = now()
	WHERE p."id" IN (SELECT "id" FROM old)
	RETURNING
		p."id",
		p."company_id",
		p."name",
		p."markup_bp",
		p."fixed_kopecks",
		p."rounding",
		p."is_default",
		p."active",
		p."version"
),
history_insert AS (
	INSERT INTO "price_profile_history" (
		"company_id",
		"profile_id",
		"actor_user_id",
		"before",
		"after"
	)
	SELECT
		o."company_id",
		o."id",
		NULL,
		jsonb_build_object(
			'name', o."name",
			'markupBp', o."markup_bp",
			'fixedKopecks', o."fixed_kopecks",
			'rounding', o."rounding",
			'isDefault', o."is_default",
			'active', o."active",
			'version', o."version"
		),
		jsonb_build_object(
			'name', u."name",
			'markupBp', u."markup_bp",
			'fixedKopecks', u."fixed_kopecks",
			'rounding', u."rounding",
			'isDefault', u."is_default",
			'active', u."active",
			'version', u."version"
		)
	FROM old AS o
	INNER JOIN updated AS u ON u."id" = o."id"
	RETURNING 1
),
audit_insert AS (
	INSERT INTO "audit_log" (
		"company_id",
		"actor_user_id",
		"action",
		"entity",
		"entity_id",
		"metadata"
	)
	SELECT
		u."company_id",
		NULL,
		'catalog.profile_updated',
		'price_profile',
		u."id"::text,
		jsonb_build_object(
			'name', u."name",
			'markupBp', u."markup_bp",
			'fixedKopecks', u."fixed_kopecks",
			'rounding', u."rounding",
			'isDefault', u."is_default",
			'active', u."active",
			'version', u."version",
			'reason', 'markup14_data_migration'
		)
	FROM updated AS u
	RETURNING 1
)
SELECT
	(SELECT count(*)::int FROM updated) AS updated_profiles,
	(SELECT count(*)::int FROM history_insert) AS history_rows,
	(SELECT count(*)::int FROM audit_insert) AS audit_rows;
--> statement-breakpoint
WITH stale AS (
	SELECT
		a."id",
		p."version" AS "price_profile_version"
	FROM "avito_export_profiles" AS a
	INNER JOIN "price_profiles" AS p
		ON p."id"::text = a."definition"->>'priceProfileId'
		AND p."company_id" = a."company_id"
	WHERE p."active" = true
		AND a."definition"->>'priceProfileVersion' IS DISTINCT FROM p."version"::text
),
updated AS (
	UPDATE "avito_export_profiles" AS a
	SET
		"definition" = jsonb_set(
			a."definition",
			'{priceProfileVersion}',
			to_jsonb(s."price_profile_version"),
			true
		),
		"version" = a."version" + 1,
		"updated_at" = now()
	FROM stale AS s
	WHERE a."id" = s."id"
	RETURNING
		a."id",
		a."company_id",
		a."version",
		a."definition"
),
audit_insert AS (
	INSERT INTO "audit_log" (
		"company_id",
		"actor_user_id",
		"action",
		"entity",
		"entity_id",
		"metadata"
	)
	SELECT
		u."company_id",
		NULL,
		'avito.profile_updated',
		'avito_export_profile',
		u."id"::text,
		jsonb_build_object(
			'version', u."version",
			'sources', CASE
				WHEN jsonb_typeof(u."definition"->'sources') = 'array'
					THEN jsonb_array_length(u."definition"->'sources')
				ELSE 0
			END,
			'reason', 'markup14_price_profile_version_sync'
		)
	FROM updated AS u
	RETURNING 1
)
SELECT
	(SELECT count(*)::int FROM updated) AS updated_avito_profiles,
	(SELECT count(*)::int FROM audit_insert) AS audit_rows;
