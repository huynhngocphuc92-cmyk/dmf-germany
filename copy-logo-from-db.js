#!/usr/bin/env node
/* eslint-disable @typescript-eslint/no-require-imports, no-console */

/**
 * Fetch the logo URL from Cloudflare D1 and save it to public/logo.png
 *
 * Usage:
 * 1. Ensure Wrangler credentials are available
 * 2. Run: node copy-logo-from-db.js
 */

const fs = require("fs");
const path = require("path");
const https = require("https");
const http = require("http");

// ============================================
// CONFIGURATION
// ============================================

const PUBLIC_DIR = path.join(__dirname, "public");
const LOGO_DEST = path.join(PUBLIC_DIR, "logo.png");

// Candidate keys that may contain the logo URL, ordered by priority.
// site_logo is the main key used by the Admin Theme page.
const LOGO_KEYS = ["site_logo", "header_logo", "logo_url", "footer_logo"];

// ============================================
// HELPER FUNCTIONS
// ============================================

/**
 * Download a file from a URL into the destination path.
 */
function downloadFile(url, destPath) {
  return new Promise((resolve, reject) => {
    const protocol = url.startsWith("https") ? https : http;
    const file = fs.createWriteStream(destPath);

    protocol
      .get(url, (response) => {
        // Follow redirects.
        if (response.statusCode === 301 || response.statusCode === 302) {
          file.close();
          fs.unlinkSync(destPath);
          return downloadFile(response.headers.location, destPath).then(resolve).catch(reject);
        }

        if (response.statusCode !== 200) {
          file.close();
          fs.unlinkSync(destPath);
          reject(new Error(`HTTP ${response.statusCode}: ${url}`));
          return;
        }

        response.pipe(file);

        file.on("finish", () => {
          file.close();
          resolve();
        });
      })
      .on("error", (err) => {
        file.close();
        if (fs.existsSync(destPath)) {
          fs.unlinkSync(destPath);
        }
        reject(err);
      });
  });
}

/**
 * Read the logo URL from Cloudflare D1.
 */
async function getLogoUrlFromDatabase() {
  const { execFileSync } = require("node:child_process");
  const sql =
    "SELECT key, value FROM site_assets WHERE key IN ('site_logo','header_logo','logo_url','footer_logo')";
  const [result] = JSON.parse(
    execFileSync(
      path.join(__dirname, "node_modules/.bin/wrangler"),
      ["d1", "execute", "dmf-talents-db", "--remote", "--json", "--command", sql],
      { cwd: __dirname, encoding: "utf8" }
    )
  );
  for (const key of LOGO_KEYS) {
    const value = result.results.find((item) => item.key === key)?.value;
    if (value) return value;
  }
  return null;
}

/**
 * Main function
 */
async function main() {
  console.log("🚀 Copying the logo from the database into public/logo.png\n");
  console.log("=".repeat(60));

  try {
    // 1. Resolve the logo URL from Cloudflare D1.
    console.log("\n📥 Step 1: Reading the logo URL from Cloudflare D1...\n");
    const logoUrl = await getLogoUrlFromDatabase();

    if (!logoUrl) {
      console.log("\n⚠️  No logo was found in the database.");
      console.log("\nKeys checked:");
      LOGO_KEYS.forEach((key) => console.log(`   - ${key}`));
      console.log("\n💡 Next steps:");
      console.log("   1. Open the admin page: http://localhost:3000/admin/theme");
      console.log('   2. Update "Logo Website" (key: site_logo) or "Header Logo"');
      console.log("   3. Save the new asset");
      console.log("   4. Run this script again: npm run copy-logo\n");
      process.exit(1);
    }

    // 2. Download the resolved logo file.
    console.log("\n📥 Step 2: Downloading the logo asset...\n");
    console.log(`   URL: ${logoUrl}`);
    console.log(`   Destination: ${LOGO_DEST}\n`);

    // Ensure the public directory exists.
    if (!fs.existsSync(PUBLIC_DIR)) {
      fs.mkdirSync(PUBLIC_DIR, { recursive: true });
      console.log(`✓ Created directory: ${PUBLIC_DIR}`);
    }

    // Warn if an existing logo file will be overwritten.
    if (fs.existsSync(LOGO_DEST)) {
      console.log(`⚠️  Existing file will be overwritten: ${LOGO_DEST}`);
    }

    await downloadFile(logoUrl, LOGO_DEST);

    // 3. Report the saved file details.
    const stats = fs.statSync(LOGO_DEST);
    const fileSizeKB = (stats.size / 1024).toFixed(2);

    console.log("=".repeat(60));
    console.log("\n✅ Done. The logo was copied successfully.\n");
    console.log("📋 File details:");
    console.log(`   - Path: ${LOGO_DEST}`);
    console.log(`   - Size: ${fileSizeKB} KB`);
    console.log(`   - Source URL: ${logoUrl}\n`);
    console.log("💡 Notes:");
    console.log("   - public/logo.png is ready to use.");
    console.log("   - The logo will appear in the website header.\n");
  } catch (error) {
    console.error("\n❌ Script failed:", error.message);
    console.error("\n💡 Check the following:");
    console.error("   1. Wrangler credentials are configured");
    console.error("   2. The logo URL stored in the database is valid");
    console.error("   3. The script can write into the public/ directory\n");
    process.exit(1);
  }
}

// Run the script when executed directly.
if (require.main === module) {
  main();
}

module.exports = { getLogoUrlFromDatabase, downloadFile };
