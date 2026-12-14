<?php
// HARMONY: serves this folder's HTML pages with Cache-Control: no-store.
// Why: the host's web server gives every static file a one-month browser cache that .htaccess cannot override,
// so after an update a browser could keep running an old form. The pages themselves stay plain HTML files.
$dir = __DIR__;
$name = basename((string) parse_url($_SERVER['REQUEST_URI'] ?? '/', PHP_URL_PATH));
if ($name === '' || $name === basename($dir)) $name = 'index.html';
if (!preg_match('/^[a-z0-9-]+\.html$/', $name) || !is_file("$dir/$name")) { http_response_code(404); exit; }
header('Content-Type: text/html; charset=utf-8');
header('Cache-Control: no-store');
readfile("$dir/$name");
