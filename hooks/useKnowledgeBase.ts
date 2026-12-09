"use client";

import { useState, useEffect } from "react";
import { KnowledgeBaseArticle } from "@/types/jsm";

interface UseKnowledgeBaseProps {
  searchQuery: string;
}

const CLIENT_KB_CACHE = new Map<string, KnowledgeBaseArticle[]>();
const MAX_CACHE_ENTRIES = 60;

function rememberKbCache(key: string, results: KnowledgeBaseArticle[]) {
  if (CLIENT_KB_CACHE.has(key)) {
    CLIENT_KB_CACHE.delete(key);
  } else if (CLIENT_KB_CACHE.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = CLIENT_KB_CACHE.keys().next().value;
    if (oldestKey !== undefined) {
      CLIENT_KB_CACHE.delete(oldestKey);
    }
  }
  CLIENT_KB_CACHE.set(key, results);
}

export function useKnowledgeBase({ searchQuery }: UseKnowledgeBaseProps) {
  const [resolved, setResolved] = useState<{
    query: string;
    results: KnowledgeBaseArticle[];
  }>({
    query: "",
    results: [],
  });

  const trimmedQuery = searchQuery.trim();
  const normalizedKey = trimmedQuery.toLowerCase();

  useEffect(() => {
    if (!trimmedQuery || trimmedQuery.length < 2) {
      return;
    }

    const cached = CLIENT_KB_CACHE.get(normalizedKey);
    if (cached) {
      const cacheTimer = window.setTimeout(() => {
        setResolved({ query: normalizedKey, results: cached });
      }, 0);
      return () => window.clearTimeout(cacheTimer);
    }

    const controller = new AbortController();

    const timer = window.setTimeout(() => {
      const url = `/api/jsm/knowledgebase?query=${encodeURIComponent(trimmedQuery)}`;

      fetch(url, {
        cache: "no-store",
        signal: controller.signal,
      })
        .then((res) => {
          if (!res.ok) throw new Error(`HTTP error ${res.status}`);
          return res.json();
        })
        .then((data) => {
          const list = (data.results || []) as KnowledgeBaseArticle[];
          rememberKbCache(normalizedKey, list);
          setResolved({ query: normalizedKey, results: list });
        })
        .catch((err) => {
          if (err.name !== "AbortError") {
            console.error("Failed to fetch KB articles:", err);
            setResolved({ query: normalizedKey, results: [] });
          }
        });
    }, 180);

    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [trimmedQuery, normalizedKey]);

  if (!trimmedQuery || trimmedQuery.length < 2) {
    return {
      kbResults: [],
      kbLoading: false,
    };
  }

  const isCurrentQueryResolved = resolved.query === normalizedKey;
  const isRelatedPrefix =
    Boolean(resolved.query) &&
    (normalizedKey.startsWith(resolved.query) ||
      resolved.query.startsWith(normalizedKey));

  return {
    kbResults: isCurrentQueryResolved
      ? resolved.results
      : isRelatedPrefix
        ? resolved.results
        : [],
    kbLoading: !isCurrentQueryResolved,
  };
}
