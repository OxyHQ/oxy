-- oxy:deploy-phase=pre
-- Ethos' dynamic thresholds: three new tables, nothing existing is altered or locked.
-- No row in ethos_standing_settings means scoring is off; nothing here activates it.
CREATE TABLE "ethos_standing_settings" (
	"id" text PRIMARY KEY NOT NULL,
	"scoring_enabled" boolean DEFAULT false NOT NULL,
	"updated_by" text,
	"updated_at" timestamp with time zone DEFAULT date_trunc('milliseconds', now()) NOT NULL,
	CONSTRAINT "ethos_standing_settings_singleton_check" CHECK ("ethos_standing_settings"."id" = 'ethos')
);
--> statement-breakpoint
CREATE TABLE "ethos_threshold_history" (
	"id" text PRIMARY KEY NOT NULL,
	"feature" text NOT NULL,
	"computed_at" timestamp with time zone NOT NULL,
	"scoring_enabled" boolean NOT NULL,
	"active_population" integer NOT NULL,
	"measured_value" integer NOT NULL,
	"target_value" integer NOT NULL,
	"action" text NOT NULL,
	"current_after" integer NOT NULL,
	"pending_after" integer,
	"pending_effective_at_after" timestamp with time zone,
	"notified" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT date_trunc('milliseconds', now()) NOT NULL,
	CONSTRAINT "ethos_threshold_history_feature_check" CHECK ("ethos_threshold_history"."feature" in ('links', 'dmStrangers', 'createCommunity')),
	CONSTRAINT "ethos_threshold_history_action_check" CHECK ("ethos_threshold_history"."action" in ('inert', 'small_population', 'unchanged', 'lowered', 'raise_announced', 'pending_lowered', 'pending_kept', 'pending_cancelled', 'raise_applied', 'raise_reannounced'))
);
--> statement-breakpoint
CREATE TABLE "ethos_thresholds" (
	"feature" text PRIMARY KEY NOT NULL,
	"current_value" integer NOT NULL,
	"pending_value" integer,
	"pending_effective_at" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT date_trunc('milliseconds', now()) NOT NULL,
	CONSTRAINT "ethos_thresholds_feature_check" CHECK ("ethos_thresholds"."feature" in ('links', 'dmStrangers', 'createCommunity')),
	CONSTRAINT "ethos_thresholds_current_nonnegative_check" CHECK ("ethos_thresholds"."current_value" >= 0),
	CONSTRAINT "ethos_thresholds_pending_pair_check" CHECK (("ethos_thresholds"."pending_value" is null) = ("ethos_thresholds"."pending_effective_at" is null)),
	CONSTRAINT "ethos_thresholds_pending_raise_check" CHECK ("ethos_thresholds"."pending_value" is null or "ethos_thresholds"."pending_value" > "ethos_thresholds"."current_value")
);
--> statement-breakpoint
CREATE INDEX "ethos_threshold_history_feature_computed_at_idx" ON "ethos_threshold_history" USING btree ("feature","computed_at" DESC NULLS LAST);