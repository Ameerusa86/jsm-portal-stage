"use client";

import React from "react";
import Link from "next/link";
import { BookOpen, ChevronRight, Loader2 } from "lucide-react";
import { Card } from "@/components/ui/card";
import { useKnowledgeBase } from "@/hooks/useKnowledgeBase";

interface KnowledgeBaseSuggestionsProps {
  query: string;
}

export const KnowledgeBaseSuggestions: React.FC<KnowledgeBaseSuggestionsProps> = ({ query }) => {
  const { kbResults: articles, kbLoading: loading } = useKnowledgeBase({
    searchQuery: query,
  });

  if (!loading && articles.length === 0) {
    return null;
  }

  return (
    <Card className="mb-6 rounded-2xl border border-blue-200/80 bg-blue-50/30 p-4 sm:p-5 shadow-xs">
      <div className="mb-3 flex items-center gap-2">
        <BookOpen className="size-5 text-blue-600" />
        <h3 className="font-semibold text-blue-900">Suggested Articles</h3>
        {loading && <Loader2 className="ml-2 size-4 animate-spin text-blue-600" />}
      </div>

      {articles.length > 0 && (
        <div className="space-y-3">
          <p className="text-xs text-blue-800">
            These articles might help you resolve your issue without submitting a ticket:
          </p>
          <div className="grid gap-3">
            {articles.slice(0, 5).map((article, index) => {
              const href = article.portalUrl || article.content?.iframeSrc || "#";
              const itemKey = String(article.id || article.portalUrl || index);
              const cardContent = (
                <Card className="rounded-xl border border-blue-200/60 bg-white p-3.5 transition-colors hover:border-blue-400 hover:bg-blue-50/50 shadow-2xs">
                  <div className="flex items-start justify-between gap-4">
                    <div className="min-w-0 flex-1">
                      <h4 className="font-semibold text-slate-900 group-hover:text-blue-600 transition-colors">
                        {article.title}
                      </h4>
                      {article.excerpt && (
                        <p className="mt-1 line-clamp-2 text-xs text-slate-500">
                          {article.excerpt.replace(/<[^>]+>/g, "")}
                        </p>
                      )}
                    </div>
                    <ChevronRight className="size-4 shrink-0 text-slate-400 group-hover:text-blue-600 mt-1 transition-transform group-hover:translate-x-0.5" />
                  </div>
                </Card>
              );

              return href.startsWith("/") ? (
                <Link key={itemKey} href={href} className="group block">
                  {cardContent}
                </Link>
              ) : (
                <a key={itemKey} href={href} className="group block">
                  {cardContent}
                </a>
              );
            })}
          </div>
        </div>
      )}
    </Card>
  );
};
