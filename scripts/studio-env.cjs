/** Discard only the documented example value so Next can load .env.local. */
function studioChildEnv(env) {
  const result = { ...env };
  if (result.SUPABASE_SERVICE_ROLE_KEY?.trim() === "your_supabase_service_role_key") delete result.SUPABASE_SERVICE_ROLE_KEY;
  return result;
}
module.exports = { studioChildEnv };
