-- oxy:deploy-phase=pre
-- `app_profile_surfaces` and `app_profiles` (OxyHQ/oxy#2602, per-application
-- profile overrides). Additive and empty: nothing reads either table until the
-- routes that arrive in the same release, and an account with no `app_profiles`
-- row shows the Oxy default everywhere, exactly as before. The foreign keys are
-- created together with their (empty) tables, so there is no existing-table scan
-- to avoid; the surfaces are seeded by the migration after this one.
CREATE TABLE "app_profile_surfaces" (
	"application_id" text PRIMARY KEY NOT NULL,
	"supports_display_name" boolean DEFAULT false NOT NULL,
	"supports_avatar" boolean DEFAULT false NOT NULL,
	"supports_bio" boolean DEFAULT false NOT NULL,
	"supports_links" boolean DEFAULT false NOT NULL,
	"bio_max_length" integer,
	"links_max" integer,
	"created_at" timestamp with time zone DEFAULT date_trunc('milliseconds', now()) NOT NULL,
	"updated_at" timestamp with time zone DEFAULT date_trunc('milliseconds', now()) NOT NULL,
	CONSTRAINT "app_profile_surfaces_bio_max_length_check" CHECK ("app_profile_surfaces"."bio_max_length" is null or "app_profile_surfaces"."bio_max_length" between 1 and 5000),
	CONSTRAINT "app_profile_surfaces_links_max_check" CHECK ("app_profile_surfaces"."links_max" is null or "app_profile_surfaces"."links_max" between 1 and 10)
);
--> statement-breakpoint
CREATE TABLE "app_profiles" (
	"user_id" text NOT NULL,
	"application_id" text NOT NULL,
	"display_name" text,
	"avatar" text,
	"bio" text,
	"links" jsonb,
	"display_name_source" text DEFAULT 'oxy' NOT NULL,
	"avatar_source" text DEFAULT 'oxy' NOT NULL,
	"bio_source" text DEFAULT 'oxy' NOT NULL,
	"links_source" text DEFAULT 'oxy' NOT NULL,
	"link_to_other_profiles" boolean DEFAULT false NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT date_trunc('milliseconds', now()) NOT NULL,
	"updated_at" timestamp with time zone DEFAULT date_trunc('milliseconds', now()) NOT NULL,
	CONSTRAINT "app_profiles_user_id_application_id_pk" PRIMARY KEY("user_id","application_id"),
	CONSTRAINT "app_profiles_version_check" CHECK ("app_profiles"."version" >= 1),
	CONSTRAINT "app_profiles_display_name_source_check" CHECK ("app_profiles"."display_name_source" in ('oxy', 'app')),
	CONSTRAINT "app_profiles_avatar_source_check" CHECK ("app_profiles"."avatar_source" in ('oxy', 'app')),
	CONSTRAINT "app_profiles_bio_source_check" CHECK ("app_profiles"."bio_source" in ('oxy', 'app')),
	CONSTRAINT "app_profiles_links_source_check" CHECK ("app_profiles"."links_source" in ('oxy', 'app')),
	CONSTRAINT "app_profiles_links_shape_check" CHECK ("app_profiles"."links" is null or (jsonb_typeof("app_profiles"."links") = 'array' and jsonb_array_length("app_profiles"."links") <= 10))
);
--> statement-breakpoint
ALTER TABLE "app_profile_surfaces" ADD CONSTRAINT "app_profile_surfaces_application_id_applications_id_fk" FOREIGN KEY ("application_id") REFERENCES "public"."applications"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app_profiles" ADD CONSTRAINT "app_profiles_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app_profiles" ADD CONSTRAINT "app_profiles_application_id_applications_id_fk" FOREIGN KEY ("application_id") REFERENCES "public"."applications"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "app_profiles_application_id_idx" ON "app_profiles" USING btree ("application_id");