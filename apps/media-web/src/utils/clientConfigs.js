// Upload-client configs for the Developer tab (PV-53). The same text as docs/clients (a test keeps them equal), with
// the API host filled in. The key stays a placeholder: the secret is shown once in its own dialog and never put
// into these snippets, downloads or the page's storage.

export const KEY_PLACEHOLDER = "pvk_YOUR_LIBRARY_KEY";

const sharex = (api) =>
  `${JSON.stringify(
    {
      Version: "16.0.0",
      Name: "Pixvault",
      DestinationType: "ImageUploader, FileUploader",
      RequestMethod: "POST",
      RequestURL: `${api}/upload`,
      Headers: { Authorization: `Bearer ${KEY_PLACEHOLDER}` },
      Parameters: { uploadNameType: "default" },
      Body: "MultipartFormData",
      FileFormName: "file",
      URL: "{json:[0].src}",
      ErrorMessage: "{json:error}",
    },
    null,
    2,
  )}\n`;

const picgo = (api) =>
  `${JSON.stringify(
    {
      picBed: {
        uploader: "web-uploader",
        current: "web-uploader",
        "web-uploader": {
          url: `${api}/upload?uploadNameType=default`,
          paramName: "file",
          jsonPath: "0.src",
          customHeader: JSON.stringify({ Authorization: `Bearer ${KEY_PLACEHOLDER}` }),
          customBody: "{}",
        },
      },
      picgoPlugins: { "picgo-plugin-web-uploader": true },
    },
    null,
    2,
  )}\n`;

const upic = (api) =>
  `${JSON.stringify(
    {
      name: "Pixvault",
      type: "custom",
      data: {
        url: `${api}/upload`,
        method: "POST",
        field: "file",
        extensions: [],
        headers: [["Authorization", `Bearer ${KEY_PLACEHOLDER}`]],
        bodys: [],
        resultPath: "[0].src",
        domain: "",
        saveKeyPath: "",
      },
    },
    null,
    2,
  )}\n`;

const curl = (api) => `curl -fsS -H "Authorization: Bearer ${KEY_PLACEHOLDER}" -F "file=@photo.png" \\\n  "${api}/upload?uploadFolder=screenshots&responseFormat=object"\n`;

/** Every client, in the order the tab shows them. `file` is the download name, when there is one. */
export const CLIENTS = [
  { id: "sharex", name: "ShareX", file: "pixvault.sxcu", text: sharex },
  { id: "picgo", name: "PicGo", file: "picgo-pixvault.json", text: picgo },
  { id: "upic", name: "uPic", file: "upic-pixvault.json", text: upic },
  { id: "curl", name: "curl", file: null, text: curl },
];

/** Roles a person may give a key: never more than their own, never manager. */
export function keyRolesFor(myRole) {
  if (myRole === "manager" || myRole === "editor") return ["viewer", "uploader", "editor"];
  if (myRole === "uploader") return ["uploader"];
  if (myRole === "viewer") return ["viewer"];
  return [];
}

/** An MCP client entry (Streamable HTTP with a bearer header), as Claude Code, Cursor and others accept it. */
export function mcpConfigFor(api) {
  return `${JSON.stringify({ mcpServers: { pixvault: { type: "http", url: `${api}/mcp`, headers: { Authorization: `Bearer ${KEY_PLACEHOLDER}` } } } }, null, 2)}\n`;
}
