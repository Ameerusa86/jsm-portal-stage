"use client";

import React from "react";

export const Footer: React.FC = () => {
  return (
    <footer className="w-full border-t border-slate-200/80 bg-white text-slate-500 text-xs pt-4 pb-[calc(1rem+env(safe-area-inset-bottom,0px))] mt-auto">
      <div className="w-full px-4 sm:px-6 lg:px-8 xl:px-10 2xl:px-12 flex flex-col sm:flex-row items-center justify-between gap-2 text-[11px]">
        <p>© {new Date().getFullYear()} EMSMC</p>
        {/* <div className="flex items-center gap-4 text-slate-400">
          <span>Enterprise Portal</span>
          <span>•</span>
          <span>Helpdesk Support</span>
        </div> */}
      </div>
    </footer>
  );
};
