/** Covers are uploaded at full size (2 MB each); the site serves small copies. */
const storage = process.env.NEXT_PUBLIC_SUPABASE_URL;

/** @type {import('next').NextConfig} */
const nextConfig = {
  images: {
    // Every upload gets a new name, so a resized copy never goes stale.
    minimumCacheTTL: 60 * 60 * 24 * 31,
    remotePatterns: storage
      ? [{ protocol: "https", hostname: new URL(storage).hostname, pathname: "/storage/v1/object/public/scenario-covers/**" }]
      : [],
  },
};
export default nextConfig;
