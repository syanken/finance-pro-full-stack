"use client";

import { useRouter } from "next/navigation";

export default function Home() {
  const router = useRouter();

  return (
    <div className="h-screen bg-[#131722] flex items-center justify-center">
      <div className="flex gap-8">
        {/* 虚拟货币 */}
        <button
          onClick={() => router.push("/crypto")}
          className="group relative w-72 h-80 rounded-2xl bg-gradient-to-br from-[#1a1f2e] to-[#131722] border border-gray-800 hover:border-[#F7931A]/50 transition-all duration-300 hover:scale-105 hover:shadow-2xl hover:shadow-[#F7931A]/10 flex flex-col items-center justify-center gap-6 overflow-hidden"
        >
          {/* 背景装饰 */}
          <div className="absolute inset-0 bg-gradient-to-br from-[#F7931A]/5 to-transparent opacity-0 group-hover:opacity-100 transition-opacity duration-300" />
          
          {/* 图标 */}
          <div className="relative w-20 h-20 rounded-full bg-[#F7931A]/10 flex items-center justify-center">
            <svg className="w-10 h-10 text-[#F7931A]" viewBox="0 0 24 24" fill="currentColor">
              <path d="M11.944 17.97L4.58 13.62 11.943 24l7.37-10.38-7.372 4.35h.003zM12.056 0L4.69 12.223l7.365 4.354 7.365-4.35L12.056 0z" />
            </svg>
          </div>

          {/* 文字 */}
          <div className="relative text-center">
            <h2 className="text-2xl font-bold text-white mb-2">虚拟货币</h2>
            <p className="text-sm text-gray-400">Crypto Market</p>
            <p className="text-xs text-gray-500 mt-2">BTC · ETH · BNB · SOL ...</p>
          </div>

          {/* 箭头 */}
          <div className="absolute bottom-6 right-6 w-8 h-8 rounded-full bg-[#F7931A]/10 flex items-center justify-center opacity-0 group-hover:opacity-100 transition-all duration-300 group-hover:translate-x-1">
            <svg className="w-4 h-4 text-[#F7931A]" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M9 5l7 7-7 7" />
            </svg>
          </div>
        </button>

        {/* A股 */}
        <button
          onClick={() => router.push("/astock")}
          className="group relative w-72 h-80 rounded-2xl bg-gradient-to-br from-[#1e1a2e] to-[#131722] border border-gray-800 hover:border-red-500/50 transition-all duration-300 hover:scale-105 hover:shadow-2xl hover:shadow-red-500/10 flex flex-col items-center justify-center gap-6 overflow-hidden"
        >
          {/* 背景装饰 */}
          <div className="absolute inset-0 bg-gradient-to-br from-red-500/5 to-transparent opacity-0 group-hover:opacity-100 transition-opacity duration-300" />

          {/* 图标 */}
          <div className="relative w-20 h-20 rounded-full bg-red-500/10 flex items-center justify-center">
            <svg className="w-10 h-10 text-red-500" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M13 7h8m0 0v8m0-8l-8 8-4-4-6 6" />
            </svg>
          </div>

          {/* 文字 */}
          <div className="relative text-center">
            <h2 className="text-2xl font-bold text-white mb-2">A股行情</h2>
            <p className="text-sm text-gray-400">A-Share Market</p>
            <p className="text-xs text-gray-500 mt-2">沪深 · 创业板 · 科创板 ...</p>
          </div>

          {/* 箭头 */}
          <div className="absolute bottom-6 right-6 w-8 h-8 rounded-full bg-red-500/10 flex items-center justify-center opacity-0 group-hover:opacity-100 transition-all duration-300 group-hover:translate-x-1">
            <svg className="w-4 h-4 text-red-500" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M9 5l7 7-7 7" />
            </svg>
          </div>
        </button>

      </div>
    </div>
  );
}
