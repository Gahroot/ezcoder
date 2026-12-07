//! Native provider auth status and API-key writes (~/.ezcoder/auth.json).

use crate::*;

// ── Native provider auth status (~/.ezcoder/auth.json) ─────────────────────────
// The AI-providers list is STATIC metadata and the "connected" badge only needs
// to read which provider keys exist in ~/.ezcoder/auth.json — neither needs the Node
// agent. Reading it natively means the login hub always renders even when the
// sidecar is slow/crashed (it used to show a blank list, identical in spirit to
// the project-folder bug). The login ACTIONS (OAuth flow, key storage, logout)
// still go through the sidecar — those genuinely need the agent.
//
// This list mirrors packages/cli/src/core/auth-providers.ts (AUTH_PROVIDERS).
// Keep the two in sync when adding a provider.

/// Absolute path to ~/.ezcoder/auth.json.
pub(crate) fn auth_file_path() -> PathBuf {
    home_dir().join(".ezcoder").join("auth.json")
}

/// One API-key option for a provider that splits auth across multiple
/// distinct endpoints/credentials (currently only Xiaomi: Token Plan vs.
/// API Credits). Mirrors `ApiKeyVariant` in
/// packages/cli/src/core/auth-providers.ts.
#[derive(PartialEq, Debug)]
pub(crate) struct ApiKeyVariant {
    /// Storage key in auth.json (distinct from the provider `value`).
    pub(crate) key: &'static str,
    /// Display label, e.g. "Token Plan" or "API Credits".
    pub(crate) label: &'static str,
    /// Base URL stored alongside this variant's credential.
    pub(crate) base_url: Option<&'static str>,
}

/// Guidance for one auth method — what it bills against and when to pick it.
/// Only providers offering a real choice (the dual-auth ones) carry these.
/// Mirrors `AuthMethodMeta` in packages/cli/src/core/auth-providers.ts.
pub(crate) struct MethodDetail {
    /// "oauth" or "apikey".
    pub(crate) method: &'static str,
    /// Button/row label, e.g. "Sign in with Grok".
    pub(crate) label: &'static str,
    /// What the user spends on this method.
    pub(crate) billing: &'static str,
    /// When to choose it.
    pub(crate) when: &'static str,
    /// Prerequisite the user must already have, if any.
    pub(crate) requires: Option<&'static str>,
}

/// Static metadata for one AI provider in the login hub. Mirrors
/// packages/cli/src/core/auth-providers.ts (AUTH_PROVIDERS) — keep in sync.
pub(crate) struct ProviderMeta {
    /// Storage key in auth.json + the value the webview passes back.
    pub(crate) value: &'static str,
    pub(crate) label: &'static str,
    pub(crate) description: &'static str,
    /// Supported auth methods, e.g. `["oauth"]`, `["apikey"]`, or both.
    pub(crate) methods: &'static [&'static str],
    /// Distinct auth.json key holding subscription OAuth credentials, for the
    /// providers that can hold OAuth *and* an API key at once. Mirrors @prestyj/core's
    /// DUAL_AUTH_PROVIDERS — OAuth-only providers store under `value` itself and
    /// leave this `None`.
    pub(crate) oauth_key: Option<&'static str>,
    /// Display name of the OAuth credential ("Grok OAuth"), for the
    /// priority note. Only meaningful alongside `oauth_key`.
    pub(crate) oauth_label: Option<&'static str>,
    /// Per-method guidance; empty when the provider offers no choice.
    pub(crate) method_details: &'static [MethodDetail],
    pub(crate) api_key_label: Option<&'static str>,
    /// Custom API base URL stored alongside an API-key credential. Used as the
    /// default when `api_key_variants` is empty.
    pub(crate) api_key_base_url: Option<&'static str>,
    /// When a provider's API-key auth splits across multiple endpoints, the
    /// choices to present (first = default). Empty for every single-credential
    /// provider.
    pub(crate) api_key_variants: &'static [ApiKeyVariant],
}

/// The provider catalog (single source of truth for app_auth_status +
/// app_auth_apikey). Order is the display order in the login hub.
/// Providers left out of the app's provider list (and so its login and
/// settings screens). Their rows stay below so logout and stored keys still
/// resolve. Mirrors @prestyj/core's `HIDDEN_PROVIDERS` (hidden-providers.ts) — keep
/// in sync.
pub(crate) const HIDDEN_PROVIDERS: &[&str] = &[];

/// Providers whose API key may point at a compatible gateway instead of the
/// vendor endpoint, with the default the transport uses (@prestyj/ai's
/// OPENROUTER_BASE_URL) for the form's placeholder.
pub(crate) const CUSTOM_BASE_URL_PROVIDERS: &[(&str, &str)] =
    &[("openrouter", "https://openrouter.ai/api/v1")];

fn allows_custom_base_url(provider: &str) -> bool {
    CUSTOM_BASE_URL_PROVIDERS
        .iter()
        .any(|(p, _)| *p == provider)
}

/// Pure: validate a user-typed base URL. Empty means "use the default" (None).
/// Anything else must be an absolute http(s) URL with a host and no embedded
/// credentials; trailing slashes are dropped so `/v1/` and `/v1` match.
pub(crate) fn normalize_base_url(raw: Option<&str>) -> Result<Option<String>, String> {
    let Some(value) = raw.map(str::trim).filter(|v| !v.is_empty()) else {
        return Ok(None);
    };
    let invalid = || "Base URL must be a full http:// or https:// address.".to_string();
    if value.len() > 2048 {
        return Err("Base URL is too long.".to_string());
    }
    let parsed = reqwest::Url::parse(value).map_err(|_| invalid())?;
    if !matches!(parsed.scheme(), "http" | "https") || parsed.host_str().is_none() {
        return Err(invalid());
    }
    if !parsed.username().is_empty() || parsed.password().is_some() {
        return Err("Put the API key in the key field, not in the base URL.".to_string());
    }
    Ok(Some(value.trim_end_matches('/').to_string()))
}

pub(crate) const AUTH_PROVIDERS: &[ProviderMeta] = &[
    ProviderMeta {
        value: "anthropic",
        label: "Anthropic",
        description: "Claude Fable 5.2, Fable 5.2 Fast, Opus 5.5, Opus 5.5 Fast, Sonnet 5.5, Haiku 5.5",
        methods: &["oauth"],
        oauth_key: None,
        oauth_label: None,
        method_details: &[],
        api_key_label: None,
        api_key_base_url: None,
        api_key_variants: &[],
    },
    ProviderMeta {
        value: "openai",
        label: "OpenAI",
        description:
            "GPT-6.2 Astra, GPT-6.2 Astra Fast, GPT-6.2 Sol, GPT-6.2 Sol Fast, GPT-6.1 Terra, GPT-6.1 Terra Fast, GPT-6 Luna, GPT-6 Luna Fast",
        methods: &["oauth"],
        oauth_key: None,
        oauth_label: None,
        method_details: &[],
        api_key_label: None,
        api_key_base_url: None,
        api_key_variants: &[],
    },
    ProviderMeta {
        value: "gemini",
        label: "Gemini",
        description: "Gemini 4 Hydrogen, 4 Neon, 4 Carbon, 3.8 Flash, 3.6 Flash, 3.5 Flash Lite, 3.1 Flash Lite, 3.1 Pro (Preview)",
        methods: &["oauth", "apikey"],
        // Never the retired legacy `gemini` entry.
        oauth_key: Some("gemini-antigravity"),
        oauth_label: Some("Google sign-in"),
        method_details: &[
            MethodDetail {
                method: "oauth",
                label: "Sign in with Google (Antigravity)",
                billing: "Your Google AI plan's quota",
                when: "Gemini 3.8 Flash, 3.6 Flash and 3.1 Pro (Preview) only; other models need the API key.",
                requires: Some("Uses Google Antigravity's sign-in. Google may restrict or suspend accounts that use it outside Antigravity. You accept that risk."),
            },
            MethodDetail {
                method: "apikey",
                label: "Google AI Studio API key",
                billing: "Eligible Google Developer Program credits may offset Gemini API charges; usage beyond those credits can cost extra.",
                when: "Create a Google AI Studio API key. EZ Coder does not set up billing.",
                requires: None,
            },
        ],
        api_key_label: Some("Google AI Studio"),
        api_key_base_url: Some("https://generativelanguage.googleapis.com/v1beta"),
        api_key_variants: &[ApiKeyVariant {
            key: "gemini-api",
            label: "Google AI Studio",
            base_url: Some("https://generativelanguage.googleapis.com/v1beta"),
        }],
    },
    ProviderMeta {
        value: "xai",
        label: "xAI (Grok)",
        description: "Grok 4.7 · OAuth or API key",
        methods: &["oauth", "apikey"],
        oauth_key: Some("xai-oauth"),
        oauth_label: Some("Grok OAuth"),
        method_details: &[
            MethodDetail {
                method: "oauth",
                label: "Sign in with Grok",
                billing: "Included with SuperGrok or X Premium.",
                when: "",
                requires: None,
            },
            MethodDetail {
                method: "apikey",
                label: "xAI API key",
                billing: "Pay-per-token on console.x.ai credits.",
                when: "",
                requires: None,
            },
        ],
        api_key_label: Some("xAI"),
        api_key_base_url: None,
        api_key_variants: &[],
    },
    ProviderMeta {
        value: "moonshot",
        label: "Moonshot",
        description: "Kimi K3, K2.8 Preview (Kimi sign-in), K2.7 Code · OAuth or API key",
        methods: &["oauth", "apikey"],
        oauth_key: Some("moonshot-oauth"),
        oauth_label: Some("Kimi OAuth"),
        method_details: &[
            MethodDetail {
                method: "oauth",
                label: "Sign in with Kimi",
                billing: "Included with a Kimi For Coding plan.",
                when: "",
                requires: None,
            },
            MethodDetail {
                method: "apikey",
                label: "Moonshot API key",
                billing: "Pay-per-token on Moonshot credits.",
                when: "",
                requires: None,
            },
        ],
        api_key_label: Some("Moonshot"),
        api_key_base_url: None,
        api_key_variants: &[],
    },
    ProviderMeta {
        value: "glm",
        label: "Z.AI (GLM)",
        description: "GLM-5.3, GLM-5.3-Flash",
        methods: &["apikey"],
        oauth_key: None,
        oauth_label: None,
        method_details: &[],
        api_key_label: Some("Z.AI"),
        api_key_base_url: None,
        api_key_variants: &[],
    },
    ProviderMeta {
        value: "minimax",
        label: "MiniMax",
        description: "MiniMax M3.1 Flash, M3",
        methods: &["apikey"],
        oauth_key: None,
        oauth_label: None,
        method_details: &[],
        api_key_label: Some("MiniMax"),
        api_key_base_url: None,
        api_key_variants: &[],
    },
    ProviderMeta {
        value: "xiaomi",
        label: "Xiaomi (MiMo)",
        description:
            "MiMo-V2.6-Pro, MiMo-V2.6-Flash, MiMo-V2.6-Pro-UltraSpeed · Token Plan or API Credits",
        methods: &["apikey"],
        oauth_key: None,
        oauth_label: None,
        method_details: &[],
        api_key_label: Some("Xiaomi MiMo"),
        api_key_base_url: Some("https://token-plan-sgp.xiaomimimo.com/v1"),
        api_key_variants: &[
            ApiKeyVariant {
                key: "xiaomi",
                label: "Token Plan",
                base_url: Some("https://token-plan-sgp.xiaomimimo.com/v1"),
            },
            ApiKeyVariant {
                key: "xiaomi-credits",
                label: "API Credits",
                base_url: Some("https://api.xiaomimimo.com/v1"),
            },
        ],
    },
    ProviderMeta {
        value: "deepseek",
        label: "DeepSeek",
        description: "DeepSeek V4 Pro, V4.1 Flash",
        methods: &["apikey"],
        oauth_key: None,
        oauth_label: None,
        method_details: &[],
        api_key_label: Some("DeepSeek"),
        api_key_base_url: None,
        api_key_variants: &[],
    },
    ProviderMeta {
        value: "sakana",
        label: "Sakana (Fugu)",
        description: "Fugu, Fugu Max, Fugu Ultra",
        methods: &["apikey"],
        oauth_key: None,
        oauth_label: None,
        method_details: &[],
        api_key_label: Some("Sakana"),
        api_key_base_url: None,
        api_key_variants: &[],
    },
    ProviderMeta {
        value: "huggingface",
        label: "Hugging Face",
        description: "Kimi K2.7 Code, DeepSeek V4.1 Flash, GPT-OSS 120B",
        methods: &["apikey"],
        oauth_key: None,
        oauth_label: None,
        method_details: &[],
        api_key_label: Some("Hugging Face"),
        api_key_base_url: None,
        api_key_variants: &[],
    },
    ProviderMeta {
        value: "opencode-go",
        label: "OpenCode Go",
        description: "Kimi K3, GLM-5.3, GLM-5.3-Flash and more Go models",
        methods: &["apikey"],
        oauth_key: None,
        oauth_label: None,
        method_details: &[MethodDetail {
            method: "apikey",
            label: "OpenCode API key",
            billing: "Uses your OpenCode Go subscription.",
            when: "Create a personal API key in the OpenCode Console, in a workspace subscribed to Go.",
            requires: None,
        }],
        api_key_label: Some("OpenCode"),
        api_key_base_url: None,
        api_key_variants: &[],
    },
    ProviderMeta {
        value: "opencode",
        label: "OpenCode Zen",
        description: "Kimi K3, GLM-5.3, GLM-5.3-Flash and more paid Zen models",
        methods: &["apikey"],
        oauth_key: None,
        oauth_label: None,
        method_details: &[MethodDetail {
            method: "apikey",
            label: "OpenCode API key",
            billing: "Pay-per-token from your OpenCode Console credits.",
            when: "Free-tier models only run inside OpenCode, so they are not listed here.",
            requires: None,
        }],
        api_key_label: Some("OpenCode"),
        api_key_base_url: None,
        api_key_variants: &[],
    },
    ProviderMeta {
        value: "openrouter",
        label: "OpenRouter",
        description: "Qwen3.8 Max · multi-provider gateway",
        methods: &["apikey"],
        oauth_key: None,
        oauth_label: None,
        method_details: &[],
        api_key_label: Some("OpenRouter"),
        api_key_base_url: None,
        api_key_variants: &[],
    },
];

/// Pure: resolve `(storage_key, base_url)` for an API-key submission to
/// `provider`, given an optional variant key. Providers with multiple
/// `api_key_variants` (currently only Xiaomi: Token Plan vs. API Credits)
/// select the matching variant, defaulting to the first/primary one when
/// `variant` is absent or unknown. Single-variant providers ignore `variant`
/// and use the flat `api_key_base_url`. Returns `None` if `provider` is
/// unknown or doesn't support API-key auth.
pub(crate) fn resolve_apikey_target(
    provider: &str,
    variant: Option<&str>,
) -> Option<(String, Option<&'static str>)> {
    let meta = AUTH_PROVIDERS
        .iter()
        .find(|p| p.value == provider && p.methods.contains(&"apikey"))?;
    if meta.api_key_variants.is_empty() {
        return Some((meta.value.to_string(), meta.api_key_base_url));
    }
    let chosen = variant
        .and_then(|v| meta.api_key_variants.iter().find(|x| x.key == v))
        .unwrap_or(&meta.api_key_variants[0]);
    Some((chosen.key.to_string(), chosen.base_url))
}

/// Native: provider list + live connection status, read directly from
/// ~/.ezcoder/auth.json. `connected` is true when a credential key is present
/// (a dual-auth provider like Moonshot/xAI is satisfied by either its OAuth key
/// or its API key; a multi-variant provider like Xiaomi is satisfied by ANY of
/// its variant keys — mirrors AuthStorage.hasProviderAuth). Never needs the
/// sidecar.
///
/// Also reports which methods are connected and which one a request would use,
/// mirroring AuthStorage's OAuth-first resolution and API-key fallback while
/// subscription OAuth usage is exhausted.
#[tauri::command]
pub(crate) async fn app_auth_status() -> serde_json::Value {
    let creds = read_auth_file();
    let mut status = auth_status_snapshot(creds.as_ref());
    status["localConnected"] = serde_json::json!(local_model_source(creds.as_ref()).await);
    status
}

/// Parse the auth file into a JSON object; missing/invalid → None (no creds).
fn read_auth_file() -> Option<serde_json::Value> {
    std::fs::read_to_string(auth_file_path())
        .ok()
        .and_then(|s| serde_json::from_str::<serde_json::Value>(&s).ok())
}

/// Whether this machine has Antigravity's OAuth client (env vars or
/// ~/.ezcoder/antigravity.json), the same check as @prestyj/core's
/// `isAntigravityConfigured`. Without it Gemini offers only the API key.
pub(crate) fn antigravity_configured() -> bool {
    let env = |k: &str| {
        std::env::var(k)
            .map(|v| !v.trim().is_empty())
            .unwrap_or(false)
    };
    if env("EZCODER_ANTIGRAVITY_CLIENT_ID") && env("EZCODER_ANTIGRAVITY_CLIENT_SECRET") {
        return true;
    }
    let path = home_dir().join(".ezcoder").join("antigravity.json");
    std::fs::read_to_string(path)
        .ok()
        .and_then(|s| serde_json::from_str::<serde_json::Value>(&s).ok())
        .is_some_and(|v| {
            let set = |k: &str| v[k].as_str().is_some_and(|s| !s.trim().is_empty());
            set("clientId") && set("clientSecret")
        })
}

/// Provider tiles from the auth file; `localConnected` is added by the command.
pub(crate) fn auth_status_snapshot(creds: Option<&serde_json::Value>) -> serde_json::Value {
    auth_status_snapshot_with(creds, antigravity_configured())
}

pub(crate) fn auth_status_snapshot_with(
    creds: Option<&serde_json::Value>,
    gemini_sign_in: bool,
) -> serde_json::Value {
    // Gemini's sign-in method exists only where the Antigravity client is set up.
    let offers = |p: &ProviderMeta, method: &str| -> bool {
        p.methods.contains(&method) && (method != "oauth" || p.value != "gemini" || gemini_sign_in)
    };
    let has_key = |key: &str| -> bool {
        creds
            .as_ref()
            .and_then(|v| v.get(key))
            .map(|v| !v.is_null())
            .unwrap_or(false)
    };
    // `usageExhaustedUntil` on an OAuth credential: set by the agent loop when the
    // subscription endpoint reported its plan usage was spent (0 when absent).
    let exhausted_until = |key: &str| -> i64 {
        creds
            .as_ref()
            .and_then(|v| v.get(key))
            .and_then(|v| v.get("usageExhaustedUntil"))
            .and_then(|v| v.as_i64())
            .unwrap_or(0)
    };
    // API-key credential present under any of the provider's key(s).
    let has_api_key = |p: &ProviderMeta| -> bool {
        if !p.methods.contains(&"apikey") {
            return false;
        }
        if p.value == "gemini" {
            return creds.and_then(|v| v.get("gemini-api")).is_some_and(|key| {
                key["accessToken"]
                    .as_str()
                    .is_some_and(|token| !token.trim().is_empty())
                    && key["refreshToken"].as_str().unwrap_or("").is_empty()
            });
        }
        if p.api_key_variants.is_empty() {
            has_key(p.value)
        } else {
            p.api_key_variants.iter().any(|v| has_key(v.key))
        }
    };
    // OAuth credential present. Dual-auth providers keep it under a distinct key;
    // OAuth-only providers store it under the provider id itself.
    let has_oauth = |p: &ProviderMeta| -> bool {
        if !offers(p, "oauth") {
            return false;
        }
        match p.oauth_key {
            Some(key) => has_key(key),
            None => has_key(p.value),
        }
    };
    let connected = |p: &ProviderMeta| -> bool { has_oauth(p) || has_api_key(p) };

    let now_ms = current_unix_millis();
    let list: Vec<serde_json::Value> = AUTH_PROVIDERS
        .iter()
        .filter(|p| !HIDDEN_PROVIDERS.contains(&p.value))
        .map(|p| {
            let oauth = has_oauth(p);
            let api_key = has_api_key(p);
            let mut connected_methods: Vec<&str> = Vec::new();
            if oauth {
                connected_methods.push("oauth");
            }
            if api_key {
                connected_methods.push("apikey");
            }
            // OAuth is sidelined only while its usage window is spent AND a key
            // exists to cover it — with no key, OAuth stays active so the real
            // usage-limit error surfaces instead of a silent billing switch.
            let sidelined_until = match p.oauth_key {
                Some(key) if oauth && api_key => {
                    let until = exhausted_until(key);
                    if until > now_ms {
                        Some(until)
                    } else {
                        None
                    }
                }
                _ => None,
            };
            let active_method = if oauth {
                if sidelined_until.is_some() {
                    Some("apikey")
                } else {
                    Some("oauth")
                }
            } else if api_key {
                Some("apikey")
            } else {
                None
            };

            let methods: Vec<&str> = p.methods.iter().copied().filter(|m| offers(p, m)).collect();
            let mut obj = serde_json::json!({
                "value": p.value,
                "label": p.label,
                "description": p.description,
                "methods": methods,
                "connected": connected(p),
                "connectedMethods": connected_methods,
            });
            if let Some(m) = active_method {
                obj["activeMethod"] = serde_json::json!(m);
            }
            if let Some(until) = sidelined_until {
                obj["oauthExhaustedUntil"] = serde_json::json!(until);
            }
            if !p.method_details.is_empty() {
                let guidance: Vec<serde_json::Value> = p
                    .method_details
                    .iter()
                    .filter(|d| offers(p, d.method))
                    .map(|d| {
                        let mut g = serde_json::json!({
                            "method": d.method,
                            "label": d.label,
                            "billing": d.billing,
                            "when": d.when,
                        });
                        if let Some(r) = d.requires {
                            g["requires"] = serde_json::json!(r);
                        }
                        g
                    })
                    .collect();
                obj["methodGuidance"] = serde_json::json!(guidance);
            }
            // Only a provider with two methods has a priority to explain. Keep the
            // wording in sync with @prestyj/core's DUAL_AUTH_PROVIDERS.
            if let (Some(oauth_label), Some(key_label), true) =
                (p.oauth_label, p.api_key_label, offers(p, "oauth"))
            {
                obj["priorityNote"] = serde_json::json!(format!(
                    "Uses {oauth_label} first; the {key_label} API key takes over when it runs out, then switches back."
                ));
            }
            if let Some(l) = p.api_key_label {
                obj["apiKeyLabel"] = serde_json::json!(l);
            }
            if let Some(u) = p.api_key_base_url {
                obj["apiKeyBaseUrl"] = serde_json::json!(u);
            }
            if let Some((_, default_url)) =
                CUSTOM_BASE_URL_PROVIDERS.iter().find(|(v, _)| *v == p.value)
            {
                obj["allowCustomBaseUrl"] = serde_json::json!(true);
                obj["defaultBaseUrl"] = serde_json::json!(default_url);
                if let Some(url) = creds
                    .as_ref()
                    .and_then(|v| v.get(p.value))
                    .and_then(|c| c.get("baseUrl"))
                    .and_then(|u| u.as_str())
                {
                    obj["currentBaseUrl"] = serde_json::json!(url);
                }
            }
            if !p.api_key_variants.is_empty() {
                let variants: Vec<serde_json::Value> = p
                    .api_key_variants
                    .iter()
                    .map(|v| {
                        serde_json::json!({
                            "key": v.key,
                            "label": v.label,
                            "baseUrl": v.base_url,
                        })
                    })
                    .collect();
                obj["apiKeyVariants"] = serde_json::json!(variants);
            }
            obj
        })
        .collect();

    serde_json::json!({ "providers": list })
}

/// Local endpoints in auth.json, split the way the sidecar's `localConnected`
/// splits them: user-added ones (`local:custom-<host>`, see `endpointIdFor`)
/// count as configured; an auto-detected one (Ollama) keeps its credential after
/// the server stops, so it's returned by base URL to be checked live.
fn local_endpoints(creds: Option<&serde_json::Value>) -> (bool, Vec<String>) {
    let mut custom = false;
    let mut detected = Vec::new();
    for (key, value) in creds.and_then(|v| v.as_object()).into_iter().flatten() {
        let Some(id) = key.strip_prefix("local:") else {
            continue;
        };
        if value.is_null() {
            continue;
        }
        if id.starts_with("custom-") {
            custom = true;
        } else if let Some(url) = value.get("baseUrl").and_then(|u| u.as_str()) {
            detected.push(url.to_string());
        }
    }
    (custom, detected)
}

/// Whether a local endpoint can serve a model right now.
async fn local_model_source(creds: Option<&serde_json::Value>) -> bool {
    let (custom, detected) = local_endpoints(creds);
    if custom {
        return true;
    }
    for base_url in detected {
        if serves_a_model(&base_url).await {
            return true;
        }
    }
    false
}

/// GET `<base>/models` and check it lists something. Its own client: the shared
/// one carries the daemon token, which must never reach another local server.
async fn serves_a_model(base_url: &str) -> bool {
    let Ok(client) = reqwest::Client::builder()
        .timeout(std::time::Duration::from_millis(800))
        .build()
    else {
        return false;
    };
    let url = format!("{}/models", base_url.trim_end_matches('/'));
    let Ok(res) = client.get(&url).send().await else {
        return false;
    };
    if !res.status().is_success() {
        return false;
    }
    res.json::<serde_json::Value>()
        .await
        .ok()
        .and_then(|v| {
            v.get("data")
                .and_then(|d| d.as_array())
                .map(|a| !a.is_empty())
        })
        .unwrap_or(false)
}

// ── Native API-key auth writes (~/.ezcoder/auth.json) ──────────────────────────
// Storing/removing an API key is a pure mutation of auth.json — the SAME file
// app_auth_status reads. Doing it natively (not via the sidecar) means a fresh
// user can log in even though their not-yet-configured sidecar may not be up:
// the sidecar used to crash on boot when no provider was configured, so a
// sidecar-routed key write would hang forever. Mirrors AuthStorage on the Node
// side (the credential shape + moonshot's dual-key logout).

/// API-key credentials never expire in practice; mirror the sidecar's ~100-year
/// horizon (365d * 100) so refresh logic never treats them as stale.
pub(crate) const API_KEY_TTL_MS: i64 = 365 * 24 * 60 * 60 * 1000 * 100;

/// Pure: build the OAuthCredentials JSON object for an API key (matches
/// AuthStorage's shape: accessToken + empty refreshToken + far-future expiry +
/// optional baseUrl). `now_ms` is injected for testability.
pub(crate) fn apikey_credential_json(
    key: &str,
    base_url: Option<&str>,
    now_ms: i64,
) -> serde_json::Value {
    let mut obj = serde_json::json!({
        "accessToken": key,
        "refreshToken": "",
        "expiresAt": now_ms + API_KEY_TTL_MS,
    });
    if let Some(url) = base_url {
        obj["baseUrl"] = serde_json::json!(url);
    }
    obj
}

/// Pure: upsert an API-key credential into the existing auth.json text
/// (read-modify-write), preserving every other provider's entry. Returns the
/// new pretty-printed JSON. `existing` is the current file contents (None when
/// the file is missing). Errors only on a malformed (non-object) existing file.
pub(crate) fn apply_apikey(
    existing: Option<&str>,
    provider: &str,
    base_url: Option<&str>,
    now_ms: i64,
    key: &str,
) -> Result<String, String> {
    let mut root = parse_auth_object(existing)?;
    if let Some(map) = root.as_object_mut() {
        map.insert(
            provider.to_string(),
            apikey_credential_json(key, base_url, now_ms),
        );
    }
    serde_json::to_string_pretty(&root).map_err(|e| e.to_string())
}

/// Pure: remove a provider's credential(s) from the existing auth.json text.
///
/// `method` scopes the removal for dual-auth providers (Moonshot, xAI), which
/// hold two independent credentials: `Some("oauth")` drops only the subscription
/// login, `Some("apikey")` drops only the key(s), and `None` disconnects the
/// provider entirely. Dropping a spent API key must not sign the user out of
/// their subscription, and vice versa.
///
/// Returns the new pretty-printed JSON (an empty object `{}` when nothing
/// remains / no file).
pub(crate) fn apply_logout(
    existing: Option<&str>,
    provider: &str,
    method: Option<&str>,
) -> Result<String, String> {
    let mut root = parse_auth_object(existing)?;
    if provider == "gemini" {
        // The retired legacy `gemini` entry is never touched.
        if let Some(map) = root.as_object_mut() {
            if method != Some("apikey") {
                map.remove("gemini-antigravity");
            }
            if method != Some("oauth") {
                map.remove("gemini-api");
            }
        }
        return serde_json::to_string_pretty(&root).map_err(|e| e.to_string());
    }
    let meta = AUTH_PROVIDERS.iter().find(|p| p.value == provider);
    if let Some(map) = root.as_object_mut() {
        if method != Some("apikey") {
            // A dual-auth provider's OAuth credential lives under its own key;
            // every other provider's lives under the provider id.
            match meta.and_then(|m| m.oauth_key) {
                Some(key) => {
                    map.remove(key);
                }
                None => {
                    map.remove(provider);
                }
            }
        }
        if method != Some("oauth") {
            // Covers single-credential providers and a dual provider's API key,
            // plus any API-key variants.
            let oauth_under_provider_id = meta
                .map(|m| m.methods.contains(&"oauth") && m.oauth_key.is_none())
                .unwrap_or(false);
            if !(oauth_under_provider_id && method == Some("apikey")) {
                map.remove(provider);
            }
            if let Some(meta) = meta {
                for v in meta.api_key_variants {
                    map.remove(v.key);
                }
            }
        }
    }
    serde_json::to_string_pretty(&root).map_err(|e| e.to_string())
}

/// Parse auth.json text into a JSON object value. Missing file → empty object.
/// A present-but-malformed/non-object file is an error (refuse to clobber it).
pub(crate) fn parse_auth_object(existing: Option<&str>) -> Result<serde_json::Value, String> {
    match existing {
        None => Ok(serde_json::json!({})),
        Some(s) if s.trim().is_empty() => Ok(serde_json::json!({})),
        Some(s) => {
            let v: serde_json::Value =
                serde_json::from_str(s).map_err(|e| format!("auth.json is not valid JSON: {e}"))?;
            if v.is_object() {
                Ok(v)
            } else {
                Err("auth.json is not a JSON object".to_string())
            }
        }
    }
}

/// Atomically write auth.json (temp file + rename), creating ~/.ezcoder if needed.
/// On unix the file is mode 0600 (credentials). Mirrors @prestyj/core's atomicWriteFile.
pub(crate) fn write_auth_file(contents: &str) -> Result<(), String> {
    let path = auth_file_path();
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    let tmp = path.with_extension(format!("{}.tmp", std::process::id()));
    std::fs::write(&tmp, contents).map_err(|e| e.to_string())?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(&tmp, std::fs::Permissions::from_mode(0o600));
    }
    std::fs::rename(&tmp, &path).map_err(|e| {
        let _ = std::fs::remove_file(&tmp);
        e.to_string()
    })?;
    Ok(())
}

/// Native: store an API key for a provider directly in ~/.ezcoder/auth.json. Never
/// touches the sidecar, so it can't hang on a not-yet-booted agent. Validates
/// that the provider exists and supports API-key auth, and that the key is
/// non-empty. `variant` selects which storage key/base URL to use for
/// providers with multiple API-key options (currently only Xiaomi); omitted or
/// unknown defaults to the first/primary variant. `base_url` overrides the
/// endpoint for providers in `CUSTOM_BASE_URL_PROVIDERS`. Returns `{ ok: true }`.
#[tauri::command]
pub(crate) fn app_auth_apikey(
    provider: String,
    key: String,
    variant: Option<String>,
    base_url: Option<String>,
) -> Result<serde_json::Value, String> {
    let key = key.trim();
    if key.is_empty() {
        return Err("API key is required".to_string());
    }
    let (storage_key, default_base_url) = resolve_apikey_target(&provider, variant.as_deref())
        .ok_or_else(|| "provider does not support API key auth".to_string())?;
    let override_url = normalize_base_url(base_url.as_deref())?;
    if override_url.is_some() && !allows_custom_base_url(&provider) {
        return Err("This provider doesn't take a custom base URL.".to_string());
    }
    let effective = override_url.as_deref().or(default_base_url);
    let existing = std::fs::read_to_string(auth_file_path()).ok();
    let now_ms = current_unix_millis();
    let next = apply_apikey(existing.as_deref(), &storage_key, effective, now_ms, key)?;
    write_auth_file(&next)?;
    Ok(serde_json::json!({ "ok": true }))
}

/// Pure: set (Some) or clear (None) the `baseUrl` on a provider's EXISTING
/// credential. Refuses when no key is stored: a keyless entry would make the
/// provider look connected.
pub(crate) fn apply_baseurl(
    existing: Option<&str>,
    provider: &str,
    base_url: Option<&str>,
) -> Result<String, String> {
    let mut root = parse_auth_object(existing)?;
    let entry = root
        .as_object_mut()
        .and_then(|m| m.get_mut(provider))
        .and_then(|e| e.as_object_mut())
        .ok_or_else(|| "Connect an API key for this provider first.".to_string())?;
    match base_url {
        Some(url) => {
            entry.insert("baseUrl".to_string(), serde_json::json!(url));
        }
        None => {
            entry.remove("baseUrl");
        }
    }
    serde_json::to_string_pretty(&root).map_err(|e| e.to_string())
}

/// Native: change only the base URL of a connected provider, keeping its key.
/// Empty input goes back to the provider default. Returns `{ ok, baseUrl }`.
#[tauri::command]
pub(crate) fn app_auth_baseurl(
    provider: String,
    base_url: Option<String>,
) -> Result<serde_json::Value, String> {
    if !allows_custom_base_url(&provider) {
        return Err("This provider doesn't take a custom base URL.".to_string());
    }
    let normalized = normalize_base_url(base_url.as_deref())?;
    let existing = std::fs::read_to_string(auth_file_path()).ok();
    let next = apply_baseurl(existing.as_deref(), &provider, normalized.as_deref())?;
    write_auth_file(&next)?;
    Ok(serde_json::json!({ "ok": true, "baseUrl": normalized }))
}

/// Native: disconnect a provider (remove its credential from ~/.ezcoder/auth.json).
/// `method` ("oauth" | "apikey") disconnects just one of a dual-auth provider's
/// two credentials; omitted, it removes all of them — including the OAuth key
/// and every API-key variant (currently only Xiaomi's). Never touches the
/// sidecar. Returns `{ ok: true }`.
#[tauri::command]
pub(crate) fn app_auth_logout(
    app: tauri::AppHandle,
    provider: String,
    method: Option<String>,
) -> Result<serde_json::Value, String> {
    if let Some(m) = method.as_deref() {
        if m != "oauth" && m != "apikey" {
            return Err(format!("unknown auth method: {m}"));
        }
    }
    let existing = std::fs::read_to_string(auth_file_path()).ok();
    // Nothing to remove and no file → succeed silently (idempotent).
    if existing.is_none() {
        return Ok(serde_json::json!({ "ok": true }));
    }
    let next = apply_logout(existing.as_deref(), &provider, method.as_deref())?;
    write_auth_file(&next)?;
    // Disconnecting removes that provider's models from `/models` and clears
    // its connection dot. Logout is deliberately native (it must work even with
    // no daemon), so the sidecar never learns about it — tell every window
    // directly, or their pickers keep offering models the user can no longer
    // authenticate against and the login screen still shows them connected.
    broadcast_agent_event(&app, "models_change", serde_json::json!({}));
    broadcast_agent_event(
        &app,
        "auth_change",
        serde_json::json!({ "provider": provider }),
    );
    Ok(serde_json::json!({ "ok": true }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn auth_providers_keep_regional_groups_and_openrouter_last() {
        let values: Vec<&str> = AUTH_PROVIDERS
            .iter()
            .map(|provider| provider.value)
            .collect();
        assert_eq!(
            values,
            vec![
                "anthropic",
                "openai",
                "gemini",
                "xai",
                "moonshot",
                "glm",
                "minimax",
                "xiaomi",
                "deepseek",
                "sakana",
                "huggingface",
                "opencode-go",
                "opencode",
                "openrouter",
            ]
        );
    }

    #[test]
    fn huggingface_key_alone_connects_native_login() {
        assert_eq!(
            resolve_apikey_target("huggingface", None),
            Some(("huggingface".to_string(), None))
        );
        let creds = serde_json::json!({"huggingface": apikey_credential_json("test", None, 0)});
        let status = auth_status_snapshot(Some(&creds));
        let connected: Vec<_> = status["providers"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|p| p["connected"] == true)
            .map(|p| p["value"].as_str().unwrap())
            .collect();
        assert_eq!(connected, ["huggingface"]);
    }

    #[test]
    fn opencode_keys_connect_and_disconnect_independently() {
        for (provider, other, label) in [
            ("opencode-go", "opencode", "OpenCode Go"),
            ("opencode", "opencode-go", "OpenCode Zen"),
        ] {
            let (key, base_url) = resolve_apikey_target(provider, None).unwrap();
            assert_eq!(key, provider);
            assert!(base_url.is_none());
            let first = apply_apikey(None, &key, None, 0, "test").unwrap();
            let creds = serde_json::from_str(&first).unwrap();
            let status = auth_status_snapshot(Some(&creds));
            let rows = status["providers"].as_array().unwrap();
            let connected: Vec<_> = rows.iter().filter(|p| p["connected"] == true).collect();
            assert_eq!(connected.len(), 1);
            assert_eq!(connected[0]["value"], provider);
            assert_eq!(connected[0]["label"], label);
            assert_eq!(
                connected[0]["connectedMethods"],
                serde_json::json!(["apikey"])
            );

            let both = apply_apikey(Some(&first), other, None, 0, "other").unwrap();
            let remaining = apply_logout(Some(&both), provider, None).unwrap();
            let creds: serde_json::Value = serde_json::from_str(&remaining).unwrap();
            assert!(creds.get(provider).is_none());
            assert_eq!(creds[other]["accessToken"], "other");
        }
    }

    #[test]
    fn auth_status_omits_hidden_providers() {
        let status = auth_status_snapshot(None);
        let values: Vec<&str> = status["providers"]
            .as_array()
            .expect("providers array")
            .iter()
            .filter_map(|p| p["value"].as_str())
            .collect();
        assert!(values.contains(&"anthropic"));
        for hidden in HIDDEN_PROVIDERS {
            assert!(!values.contains(hidden), "{hidden} is still listed");
        }
    }

    #[test]
    fn local_endpoints_splits_user_added_from_auto_detected() {
        let creds = serde_json::json!({
            "anthropic": { "accessToken": "t" },
            "local:ollama": { "accessToken": "local", "baseUrl": "http://127.0.0.1:11434/v1" },
            "local:gone": null,
        });
        assert_eq!(
            local_endpoints(Some(&creds)),
            (false, vec!["http://127.0.0.1:11434/v1".to_string()])
        );
        let custom = serde_json::json!({ "local:custom-gw": { "accessToken": "k" } });
        assert_eq!(local_endpoints(Some(&custom)), (true, vec![]));
        assert_eq!(local_endpoints(None), (false, vec![]));
    }

    #[test]
    fn a_stopped_ollama_is_not_a_model_source() {
        // Port 9 (discard) on loopback is closed on CI and dev machines.
        install_rustls_provider();
        let creds = serde_json::json!({
            "local:ollama": { "accessToken": "local", "baseUrl": "http://127.0.0.1:9/v1" },
        });
        assert!(!tauri::async_runtime::block_on(local_model_source(Some(
            &creds
        ))));
    }

    #[test]
    fn resolve_apikey_target_gates_on_apikey_support() {
        // OAuth-only provider → not an API-key provider.
        assert!(resolve_apikey_target("anthropic", None).is_none());
        // Unknown provider → None.
        assert!(resolve_apikey_target("nope", None).is_none());
        // API-key provider with no custom base URL, no variants.
        assert_eq!(
            resolve_apikey_target("glm", None),
            Some(("glm".to_string(), None)),
        );
        // Moonshot supports both oauth + apikey, no variants.
        assert_eq!(
            resolve_apikey_target("moonshot", None),
            Some(("moonshot".to_string(), None)),
        );
        // xAI uses the public OpenAI-compatible API with a console.x.ai key.
        assert_eq!(
            resolve_apikey_target("xai", None),
            Some(("xai".to_string(), None)),
        );
    }

    #[test]
    fn resolve_apikey_target_xiaomi_defaults_to_token_plan() {
        // No variant requested → first/primary variant (Token Plan), storage
        // key unchanged from the provider id for backward compat.
        assert_eq!(
            resolve_apikey_target("xiaomi", None),
            Some((
                "xiaomi".to_string(),
                Some("https://token-plan-sgp.xiaomimimo.com/v1")
            )),
        );
    }

    #[test]
    fn resolve_apikey_target_xiaomi_credits_variant() {
        assert_eq!(
            resolve_apikey_target("xiaomi", Some("xiaomi-credits")),
            Some((
                "xiaomi-credits".to_string(),
                Some("https://api.xiaomimimo.com/v1")
            )),
        );
    }

    #[test]
    fn resolve_apikey_target_unknown_variant_falls_back_to_first() {
        assert_eq!(
            resolve_apikey_target("xiaomi", Some("bogus")),
            Some((
                "xiaomi".to_string(),
                Some("https://token-plan-sgp.xiaomimimo.com/v1")
            )),
        );
    }

    #[test]
    fn apply_logout_xiaomi_drops_both_variant_keys() {
        let existing = r#"{ "xiaomi": { "accessToken": "tp", "refreshToken": "", "expiresAt": 1 }, "xiaomi-credits": { "accessToken": "cr", "refreshToken": "", "expiresAt": 1 } }"#;
        let out = apply_logout(Some(existing), "xiaomi", None).unwrap();
        let v: serde_json::Value = serde_json::from_str(&out).unwrap();
        assert!(v.get("xiaomi").is_none());
        assert!(v.get("xiaomi-credits").is_none());
    }

    #[test]
    fn apikey_credential_has_far_future_expiry_and_optional_base_url() {
        let now = 1_000_000_000_000i64;
        let cred = apikey_credential_json("sk-test", None, now);
        assert_eq!(cred["accessToken"], "sk-test");
        assert_eq!(cred["refreshToken"], "");
        assert_eq!(cred["expiresAt"].as_i64().unwrap(), now + API_KEY_TTL_MS);
        assert!(cred.get("baseUrl").is_none());

        let with_url = apikey_credential_json("k", Some("https://x/v1"), now);
        assert_eq!(with_url["baseUrl"], "https://x/v1");
    }

    #[test]
    fn apply_apikey_creates_file_when_missing() {
        let out = apply_apikey(None, "glm", None, 0, "sk-1").unwrap();
        let v: serde_json::Value = serde_json::from_str(&out).unwrap();
        assert_eq!(v["glm"]["accessToken"], "sk-1");
    }

    #[test]
    fn apply_apikey_preserves_other_providers() {
        let existing = r#"{ "anthropic": { "accessToken": "oauth-tok", "refreshToken": "r", "expiresAt": 5 } }"#;
        let out = apply_apikey(Some(existing), "glm", None, 0, "sk-1").unwrap();
        let v: serde_json::Value = serde_json::from_str(&out).unwrap();
        // New provider added.
        assert_eq!(v["glm"]["accessToken"], "sk-1");
        // Existing provider untouched.
        assert_eq!(v["anthropic"]["accessToken"], "oauth-tok");
        assert_eq!(v["anthropic"]["refreshToken"], "r");
    }

    #[test]
    fn apply_apikey_carries_base_url() {
        let out = apply_apikey(None, "xiaomi", Some("https://x/v1"), 0, "sk-2").unwrap();
        let v: serde_json::Value = serde_json::from_str(&out).unwrap();
        assert_eq!(v["xiaomi"]["baseUrl"], "https://x/v1");
    }

    #[test]
    fn normalize_base_url_accepts_gateways_and_strips_trailing_slashes() {
        assert_eq!(normalize_base_url(None).unwrap(), None);
        assert_eq!(normalize_base_url(Some("   ")).unwrap(), None);
        assert_eq!(
            normalize_base_url(Some(" https://gw.example.com/v1/ ")).unwrap(),
            Some("https://gw.example.com/v1".to_string())
        );
        assert_eq!(
            normalize_base_url(Some("http://127.0.0.1:8080/api/v1//")).unwrap(),
            Some("http://127.0.0.1:8080/api/v1".to_string())
        );
    }

    #[test]
    fn normalize_base_url_rejects_non_http_and_embedded_credentials() {
        for bad in [
            "ftp://gw.example.com",
            "gw.example.com/v1",
            "javascript:alert(1)",
            "file:///etc/passwd",
            "https://user:pass@gw.example.com/v1",
        ] {
            assert!(
                normalize_base_url(Some(bad)).is_err(),
                "{bad} should be rejected"
            );
        }
    }

    #[test]
    fn apply_baseurl_sets_and_clears_without_touching_the_key() {
        let existing =
            r#"{ "openrouter": { "accessToken": "secret", "refreshToken": "", "expiresAt": 1 } }"#;
        let with = apply_baseurl(
            Some(existing),
            "openrouter",
            Some("https://gw.example.com/v1"),
        )
        .expect("set");
        let v: serde_json::Value = serde_json::from_str(&with).unwrap();
        assert_eq!(v["openrouter"]["baseUrl"], "https://gw.example.com/v1");
        assert_eq!(v["openrouter"]["accessToken"], "secret");

        let cleared = apply_baseurl(Some(&with), "openrouter", None).expect("clear");
        let v2: serde_json::Value = serde_json::from_str(&cleared).unwrap();
        assert!(v2["openrouter"].get("baseUrl").is_none());
        assert_eq!(v2["openrouter"]["accessToken"], "secret");
    }

    #[test]
    fn apply_baseurl_requires_an_existing_credential() {
        let existing = r#"{ "glm": { "accessToken": "k", "refreshToken": "", "expiresAt": 1 } }"#;
        assert!(apply_baseurl(
            Some(existing),
            "openrouter",
            Some("https://gw.example.com/v1")
        )
        .is_err());
        assert!(apply_baseurl(None, "openrouter", Some("https://gw.example.com/v1")).is_err());
    }

    #[test]
    fn auth_status_offers_a_base_url_only_where_allowed() {
        let creds = serde_json::json!({
            "openrouter": { "accessToken": "k", "refreshToken": "", "expiresAt": 1, "baseUrl": "https://gw.example.com/v1" },
        });
        let status = auth_status_snapshot(Some(&creds));
        let providers = status["providers"].as_array().unwrap();
        let find = |value: &str| providers.iter().find(|p| p["value"] == value).unwrap();

        let openrouter = find("openrouter");
        assert_eq!(openrouter["allowCustomBaseUrl"], serde_json::json!(true));
        assert_eq!(openrouter["defaultBaseUrl"], "https://openrouter.ai/api/v1");
        assert_eq!(openrouter["currentBaseUrl"], "https://gw.example.com/v1");
        assert!(find("anthropic").get("allowCustomBaseUrl").is_none());
    }

    #[test]
    fn apply_apikey_rejects_malformed_file() {
        assert!(apply_apikey(Some("not json"), "glm", None, 0, "k").is_err());
        assert!(apply_apikey(Some("[1,2,3]"), "glm", None, 0, "k").is_err());
    }

    #[test]
    fn apply_logout_removes_provider() {
        let existing = r#"{ "glm": { "accessToken": "k", "refreshToken": "", "expiresAt": 1 }, "openai": { "accessToken": "o", "refreshToken": "", "expiresAt": 1 } }"#;
        let out = apply_logout(Some(existing), "glm", None).unwrap();
        let v: serde_json::Value = serde_json::from_str(&out).unwrap();
        assert!(v.get("glm").is_none());
        assert_eq!(v["openai"]["accessToken"], "o");
    }

    #[test]
    fn apply_logout_moonshot_drops_both_keys() {
        let existing = r#"{ "moonshot": { "accessToken": "key", "refreshToken": "", "expiresAt": 1 }, "moonshot-oauth": { "accessToken": "oauth", "refreshToken": "r", "expiresAt": 1 } }"#;
        let out = apply_logout(Some(existing), "moonshot", None).unwrap();
        let v: serde_json::Value = serde_json::from_str(&out).unwrap();
        assert!(v.get("moonshot").is_none());
        assert!(v.get("moonshot-oauth").is_none());
    }

    #[test]
    fn apply_logout_xai_drops_both_keys() {
        let existing = r#"{ "xai": { "accessToken": "key", "refreshToken": "", "expiresAt": 1 }, "xai-oauth": { "accessToken": "oauth", "refreshToken": "r", "expiresAt": 1 } }"#;
        let out = apply_logout(Some(existing), "xai", None).unwrap();
        let v: serde_json::Value = serde_json::from_str(&out).unwrap();
        assert!(v.get("xai").is_none());
        assert!(v.get("xai-oauth").is_none());
    }

    #[test]
    fn apply_logout_scoped_to_one_method_keeps_the_other() {
        // Disconnecting Grok OAuth must leave a configured API key usable, and
        // dropping a spent API key must not sign the user out of the subscription.
        let existing = r#"{ "xai": { "accessToken": "key", "refreshToken": "", "expiresAt": 1 }, "xai-oauth": { "accessToken": "oauth", "refreshToken": "r", "expiresAt": 1 } }"#;

        let out = apply_logout(Some(existing), "xai", Some("oauth")).unwrap();
        let v: serde_json::Value = serde_json::from_str(&out).unwrap();
        assert!(v.get("xai-oauth").is_none());
        assert_eq!(v["xai"]["accessToken"], "key");

        let out = apply_logout(Some(existing), "xai", Some("apikey")).unwrap();
        let v: serde_json::Value = serde_json::from_str(&out).unwrap();
        assert!(v.get("xai").is_none());
        assert_eq!(v["xai-oauth"]["accessToken"], "oauth");
    }

    #[test]
    fn apply_logout_oauth_only_provider_uses_provider_id_key() {
        // Anthropic has no distinct OAuth key — its credential IS `anthropic`.
        let existing =
            r#"{ "anthropic": { "accessToken": "t", "refreshToken": "r", "expiresAt": 1 } }"#;
        let out = apply_logout(Some(existing), "anthropic", Some("oauth")).unwrap();
        let v: serde_json::Value = serde_json::from_str(&out).unwrap();
        assert!(v.get("anthropic").is_none());
    }

    #[test]
    fn gemini_status_and_logout_ignore_legacy_oauth() {
        let legacy = serde_json::json!({ "accessToken": "old", "refreshToken": "old-refresh" });
        let mut creds =
            serde_json::json!({ "gemini": legacy, "openai": { "accessToken": "other" } });
        let gemini = |creds: &serde_json::Value| {
            auth_status_snapshot_with(Some(creds), true)["providers"]
                .as_array()
                .unwrap()
                .iter()
                .find(|p| p["value"] == "gemini")
                .unwrap()
                .clone()
        };
        assert_eq!(gemini(&creds)["connected"], false);
        assert_eq!(
            gemini(&creds)["methods"],
            serde_json::json!(["oauth", "apikey"])
        );
        creds["gemini-api"] = serde_json::json!({ "accessToken": "key", "refreshToken": "" });
        assert_eq!(gemini(&creds)["activeMethod"], "apikey");
        let input = creds.to_string();
        let out = apply_logout(Some(&input), "gemini", Some("oauth")).unwrap();
        let v: serde_json::Value = serde_json::from_str(&out).unwrap();
        assert_eq!(v, creds);
        for method in [None, Some("apikey")] {
            let out = apply_logout(Some(&input), "gemini", method).unwrap();
            let v: serde_json::Value = serde_json::from_str(&out).unwrap();
            assert_eq!(v["gemini"], legacy);
            assert_eq!(v["openai"], creds["openai"]);
            assert!(v.get("gemini-api").is_none());
            assert_eq!(gemini(&v)["connected"], false);
        }
    }

    #[test]
    fn gemini_offers_only_the_key_without_an_antigravity_client() {
        let creds = serde_json::json!({
            "gemini-antigravity": { "accessToken": "ag", "refreshToken": "r", "expiresAt": 1 },
            "gemini-api": { "accessToken": "key", "refreshToken": "" },
        });
        let status = auth_status_snapshot_with(Some(&creds), false)["providers"]
            .as_array()
            .unwrap()
            .iter()
            .find(|p| p["value"] == "gemini")
            .unwrap()
            .clone();
        assert_eq!(status["methods"], serde_json::json!(["apikey"]));
        assert_eq!(status["connectedMethods"], serde_json::json!(["apikey"]));
        assert_eq!(status["activeMethod"], "apikey");
        assert!(status.get("priorityNote").is_none());
        let guidance = status["methodGuidance"].as_array().unwrap();
        assert_eq!(guidance.len(), 1);
        assert_eq!(guidance[0]["method"], "apikey");
    }

    #[test]
    fn gemini_antigravity_sign_in_status_and_logout() {
        let legacy = serde_json::json!({ "accessToken": "old", "refreshToken": "old-refresh" });
        let sign_in =
            serde_json::json!({ "accessToken": "ag", "refreshToken": "r", "expiresAt": 1 });
        let key = serde_json::json!({ "accessToken": "key", "refreshToken": "" });
        let creds = serde_json::json!({
            "gemini": legacy,
            "gemini-antigravity": sign_in,
            "gemini-api": key,
        });
        let gemini = |creds: &serde_json::Value| {
            auth_status_snapshot_with(Some(creds), true)["providers"]
                .as_array()
                .unwrap()
                .iter()
                .find(|p| p["value"] == "gemini")
                .unwrap()
                .clone()
        };
        let status = gemini(&creds);
        assert_eq!(
            status["connectedMethods"],
            serde_json::json!(["oauth", "apikey"])
        );
        assert_eq!(status["activeMethod"], "oauth");
        assert_eq!(
            status["priorityNote"],
            "Uses Google sign-in first; the Google AI Studio API key takes over when it runs out, then switches back."
        );
        let oauth_guide = &status["methodGuidance"][0];
        assert_eq!(oauth_guide["method"], "oauth");
        assert!(oauth_guide["requires"]
            .as_str()
            .unwrap()
            .contains("Google may restrict or suspend accounts"));

        let mut exhausted = creds.clone();
        exhausted["gemini-antigravity"]["usageExhaustedUntil"] =
            serde_json::json!(current_unix_millis() + 60_000);
        assert_eq!(gemini(&exhausted)["activeMethod"], "apikey");

        let input = creds.to_string();
        let v: serde_json::Value =
            serde_json::from_str(&apply_logout(Some(&input), "gemini", Some("oauth")).unwrap())
                .unwrap();
        assert!(v.get("gemini-antigravity").is_none());
        assert_eq!(v["gemini-api"], key);
        assert_eq!(v["gemini"], legacy);
        let v: serde_json::Value =
            serde_json::from_str(&apply_logout(Some(&input), "gemini", Some("apikey")).unwrap())
                .unwrap();
        assert_eq!(v["gemini-antigravity"], sign_in);
        assert!(v.get("gemini-api").is_none());
        let v: serde_json::Value =
            serde_json::from_str(&apply_logout(Some(&input), "gemini", None).unwrap()).unwrap();
        assert_eq!(v, serde_json::json!({ "gemini": legacy }));
    }

    #[test]
    fn resolve_apikey_target_gemini_never_overwrites_the_oauth_login() {
        assert_eq!(
            resolve_apikey_target("gemini", None),
            Some((
                "gemini-api".to_string(),
                Some("https://generativelanguage.googleapis.com/v1beta")
            )),
        );
    }

    #[test]
    fn apply_logout_missing_file_is_empty_object() {
        let out = apply_logout(None, "glm", None).unwrap();
        assert_eq!(out.trim(), "{}");
    }
}
