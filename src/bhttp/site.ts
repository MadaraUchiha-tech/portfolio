// The files served by the demo server: the same as www/ in the bhttp repository.

export const SITE_FILES: Readonly<Record<string, string>> = {
	"/index.html": "<!doctype html>\n<h1>hello, binary</h1>\n",
	"/about.html":
		"<!doctype html>\n<title>About</title>\n<p>Served by bserve over BHTTP/1: fixed 8-octet frame headers,\nindexed header names, and frame types a receiver skips if it does not know them.</p>\n",
	"/style.css": "body { font-family: sans-serif; }\n",
	"/docs/index.html": "docs index\n",
};
