declare namespace Cloudflare {
  interface Env {
    DB?: D1Database;
    BUCKET?: R2Bucket;
    SUPABASE_URL?: string;
    SUPABASE_PUBLISHABLE_KEY?: string;
    TRACKDOC_FILE_PROOF?: string;
    TRACKDOC_LINE_DIGEST_SECRET?: string;
    TRACKDOC_LINE_ACCESS_TOKEN?: string;
    TRACKDOC_LINE_CHANNEL_SECRET?: string;
    TRACKDOC_LINE_GROUP_ID?: string;
    TRACKDOC_LINE_PAIR_CODE?: string;
    TRACKDOC_LINE_MODE?: string;
    TRACKDOC_LINE_MANUAL_REFERENCE?: string;
    TRACKDOC_LINE_START_DAY?: string;
  }
}
