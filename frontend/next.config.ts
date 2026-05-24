import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  output: "export",
  allowedDevOrigins: ["192.168.137.1","192.168.1.5"],
};

export default nextConfig;
