// How large a file TenderOS takes, and of which types. The drop zone's words
// and the check before a file is sent both read these, so the limit is one
// setting here, held to the api's by uploadLimit.test.ts.

// The api's max_upload_size_mb (tenderos_backend/core/config.py). The api
// counts it in units of 1024 * 1024 bytes, and the words say "MB", as the
// api's own messages do. nginx's body limit is one more (apps/web/nginx.conf;
// tests/unit/test_web_proxy_config.py), so the api's own 413 is the answer
// just past it, never nginx's HTML one.
export const UPLOAD_LIMIT_MB = 50;

// The api's limit is on the whole request (main.py checks Content-Length), and
// a request is the file and the form round it: the boundary lines, the field's
// name, the file's name and its type. Measured in Chromium on 21 Dec: 184 bytes
// round a file called a.pdf, and at most 990 round a file whose name is 255
// characters, each three bytes in UTF-8 (a quotation mark is sent as %22, also
// three). Four times that is held back, so a file this check takes is never
// refused for its size.
export const MULTIPART_ALLOWANCE_BYTES = 4096;

export const MAX_FILE_BYTES = UPLOAD_LIMIT_MB * 1024 * 1024 - MULTIPART_ALLOWANCE_BYTES;

// The types the api takes for a bid's documents (routes/documents.py,
// UPLOAD_TYPES). A .csv is taken for the employee master only, on a page of its
// own.
export const ACCEPTED_EXTENSIONS = [".pdf", ".docx", ".xlsx"] as const;

// For the file input's accept attribute.
export const ACCEPT = ACCEPTED_EXTENSIONS.join(",");
