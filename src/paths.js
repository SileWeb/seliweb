// Post ka URL: /<category ka url_path>/<slug>  (jaise /game/tank-battle-retro)
export const postPath = (s) => `/${s?.categories?.url_path || "software"}/${s?.slug}`;