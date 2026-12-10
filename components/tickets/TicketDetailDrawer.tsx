"use client";

import React, { useState, useEffect, useRef } from "react";
import Image from "next/image";
import {
  X,
  ExternalLink,
  Copy,
  Check,
  Send,
  MessageSquare,
  AlertCircle,
  AlertTriangle,
  Ban,
  Clock,
  Loader2,
  XCircle,
  CheckCircle2,
  Share2,
  Paperclip,
  FileText,
  Download,
  UserPlus,
  Users,
  ChevronDown,
  Search,
  Image as ImageIcon,
} from "lucide-react";
import {
  Choice,
  TicketAttachment,
  TicketDetail,
  TicketParticipant,
} from "@/types/jsm";
import {
  StatusBadge,
  PriorityChip,
  ClientBadge,
  formatRelativeTime,
  formatFullDate,
  getStatusStyle,
} from "./TicketBadge";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Card } from "@/components/ui/card";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Separator } from "@/components/ui/separator";
import { cn } from "@/lib/utils";
import { toast } from "sonner";

interface TicketDetailDrawerProps {
  ticketKey: string | null;
  onClose: () => void;
  onTicketUpdated?: (
    updatedKey: string,
    newStatus: string,
    cancellationRequested?: boolean
  ) => void;
}

interface WorkflowStep {
  id: string;
  label: string;
  state: "completed" | "current" | "upcoming" | "canceled";
  date?: string | null;
  description?: string;
  isTerminal?: boolean;
}

function formatShortDate(isoDate?: string | null): string {
  if (!isoDate) return "";
  try {
    const d = new Date(isoDate);
    if (isNaN(d.getTime())) return "";
    return d.toLocaleDateString(undefined, {
      month: "short",
      day: "numeric",
    });
  } catch {
    return "";
  }
}

function formatFileSize(bytes?: number): string {
  if (!bytes || bytes <= 0) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/**
 * Dynamically constructs the workflow milestones based on actual Jira history,
 * current status, and resolution without hardcoding static steps.
 */
function buildDynamicWorkflowSteps(detail: TicketDetail): WorkflowStep[] {
  const currentStatusRaw = detail.status || "Submitted";
  const currentStatus = currentStatusRaw.trim();
  const lowerStatus = currentStatus.toLowerCase();
  const cat = (detail.statusCategory || "").toLowerCase();

  const isCancellationRequested =
    lowerStatus.includes("cancellation requested");

  const isCanceled =
    !isCancellationRequested &&
    (cat === "canceled" ||
      lowerStatus.includes("cancel") ||
      lowerStatus.includes("withdraw") ||
      (detail.resolution?.name || "").toLowerCase().includes("cancel"));

  const isResolved =
    !isCanceled &&
    !isCancellationRequested &&
    (cat === "done" ||
      lowerStatus.includes("resolved") ||
      lowerStatus.includes("closed") ||
      lowerStatus.includes("completed") ||
      lowerStatus.includes("done"));

  const history = Array.isArray(detail.statusHistory)
    ? detail.statusHistory
    : [];

  const uniqueHistory: { status: string; date: string | null; cat?: string }[] =
    [];
  const seenStatuses = new Set<string>();

  for (const h of history) {
    if (!h.status) continue;
    const norm = h.status.toLowerCase().trim();
    if (!seenStatuses.has(norm)) {
      seenStatuses.add(norm);
      uniqueHistory.push({
        status: h.status,
        date: h.statusDate,
        cat: (h.statusCategory || "").toLowerCase(),
      });
    }
  }

  if (uniqueHistory.length >= 2) {
    const steps: WorkflowStep[] = uniqueHistory.map((item, idx) => {
      const isLast = idx === uniqueHistory.length - 1;
      const itemLower = item.status.toLowerCase();
      const itemIsCanceled =
        !itemLower.includes("cancellation requested") &&
        (itemLower.includes("cancel") || itemLower.includes("withdraw"));

      let state: "completed" | "current" | "upcoming" | "canceled" =
        "completed";

      if (itemIsCanceled) {
        state = "canceled";
      } else if (isLast) {
        if (isResolved) {
          state = "completed";
        } else if (isCanceled) {
          state = "canceled";
        } else {
          state = "current";
        }
      } else {
        state = "completed";
      }

      return {
        id: `step-${idx}-${item.status}`,
        label: item.status,
        state,
        date: item.date,
        isTerminal: isLast && (isResolved || isCanceled),
      };
    });

    const lastStep = steps[steps.length - 1];
    if (isCanceled && lastStep.state !== "canceled") {
      steps.push({
        id: "step-canceled",
        label: currentStatus.includes("Withdraw") ? "Withdrawn" : "Canceled",
        state: "canceled",
        date: detail.updated || new Date().toISOString(),
        isTerminal: true,
      });
    } else if (
      isResolved &&
      !/resolved|closed|done|completed/i.test(lastStep.label)
    ) {
      steps.push({
        id: "step-resolved",
        label: detail.status || "Resolved",
        state: "completed",
        date: detail.resolution?.date || detail.updated,
        isTerminal: true,
      });
    }

    return steps;
  }

  const steps: WorkflowStep[] = [];

  steps.push({
    id: "step-submitted",
    label: "Submitted",
    state: "completed",
    date: detail.created,
  });

  if (isCanceled) {
    steps.push({
      id: "step-progress",
      label: "In Progress",
      state: "completed",
      date: detail.created ? detail.created : null,
    });
    steps.push({
      id: "step-canceled",
      label: currentStatus.includes("Withdraw") ? "Withdrawn" : "Canceled",
      state: "canceled",
      date: detail.updated,
      isTerminal: true,
    });
    return steps;
  }

  if (isCancellationRequested) {
    steps.push({
      id: "step-progress",
      label: "In Progress",
      state: "completed",
    });
    steps.push({
      id: "step-cancel-req",
      label: "Cancellation Requested",
      state: "current",
      date: detail.updated,
    });
    steps.push({
      id: "step-terminal",
      label: "Pending Closure",
      state: "upcoming",
      isTerminal: true,
    });
    return steps;
  }

  if (isResolved) {
    steps.push({
      id: "step-review",
      label: "Reviewed",
      state: "completed",
    });
    steps.push({
      id: "step-progress",
      label: "In Progress",
      state: "completed",
    });
    steps.push({
      id: "step-resolved",
      label: currentStatus || "Resolved",
      state: "completed",
      date: detail.resolution?.date || detail.updated,
      isTerminal: true,
    });
    return steps;
  }

  if (
    lowerStatus.includes("customer") ||
    lowerStatus.includes("pending customer") ||
    lowerStatus.includes("waiting for you") ||
    lowerStatus.includes("need info")
  ) {
    steps.push({
      id: "step-review",
      label: "Under Review",
      state: "completed",
    });
    steps.push({
      id: "step-waiting-customer",
      label: currentStatus,
      state: "current",
      date: detail.updated,
      description: "Awaiting customer response",
    });
    steps.push({
      id: "step-resolution",
      label: "Resolution",
      state: "upcoming",
      isTerminal: true,
    });
    return steps;
  }

  if (
    lowerStatus.includes("approval") ||
    lowerStatus.includes("manager") ||
    lowerStatus.includes("pending approval")
  ) {
    steps.push({
      id: "step-approval",
      label: currentStatus,
      state: "current",
      date: detail.updated,
      description: "Awaiting manager approval",
    });
    steps.push({
      id: "step-fulfillment",
      label: "Fulfillment",
      state: "upcoming",
    });
    steps.push({
      id: "step-resolution",
      label: "Resolution",
      state: "upcoming",
      isTerminal: true,
    });
    return steps;
  }

  if (
    lowerStatus.includes("open") ||
    lowerStatus.includes("to do") ||
    lowerStatus.includes("submitted") ||
    lowerStatus.includes("waiting for support")
  ) {
    steps[0].state = "current";
    steps[0].label = currentStatus;
    steps.push({
      id: "step-review",
      label: "Triage & Review",
      state: "upcoming",
    });
    steps.push({
      id: "step-progress",
      label: "In Progress",
      state: "upcoming",
    });
    steps.push({
      id: "step-resolution",
      label: "Resolution",
      state: "upcoming",
      isTerminal: true,
    });
    return steps;
  }

  steps.push({
    id: "step-review",
    label: "Under Review",
    state: "completed",
  });
  steps.push({
    id: "step-current",
    label: currentStatus,
    state: "current",
    date: detail.updated,
  });
  steps.push({
    id: "step-resolution",
    label: "Resolution",
    state: "upcoming",
    isTerminal: true,
  });

  return steps;
}

const AttachmentList: React.FC<{
  attachments: TicketAttachment[];
  compact?: boolean;
}> = ({ attachments, compact = false }) => {
  if (!attachments || attachments.length === 0) return null;

  const images = attachments.filter((a) => a.isImage);
  const files = attachments.filter((a) => !a.isImage);

  return (
    <div className="space-y-2.5">
      {images.length > 0 && (
        <div
          className={cn(
            "grid gap-2.5",
            compact ? "grid-cols-2 sm:grid-cols-3" : "grid-cols-2 sm:grid-cols-3"
          )}
        >
          {images.map((img) => (
            <a
              key={img.id}
              href={img.url}
              target="_blank"
              rel="noreferrer"
              className="group relative rounded-xl border border-slate-200/90 bg-slate-50 overflow-hidden block hover:border-blue-400 transition-all shadow-2xs"
              title={`Open ${img.filename}`}
            >
              <div className="relative w-full h-24 bg-slate-100 flex items-center justify-center overflow-hidden">
                <Image
                  src={img.thumbnailUrl || img.url}
                  alt={img.filename}
                  fill
                  unoptimized
                  className="object-cover group-hover:scale-105 transition-transform duration-200"
                />
              </div>
              <div className="px-2.5 py-1.5 bg-white border-t border-slate-100 flex items-center justify-between gap-1.5">
                <span className="text-[11px] font-medium text-slate-700 truncate">
                  {img.filename}
                </span>
                <ExternalLink className="size-3 text-slate-400 group-hover:text-blue-600 shrink-0" />
              </div>
            </a>
          ))}
        </div>
      )}

      {files.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {files.map((att) => (
            <a
              key={att.id}
              href={`${att.url}&download=1`}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-2 px-3 py-1.5 rounded-xl bg-slate-50 hover:bg-blue-50/70 border border-slate-200/90 hover:border-blue-300 text-xs text-slate-700 hover:text-blue-700 transition-colors group max-w-full"
              title={`Download ${att.filename}`}
            >
              <FileText className="size-3.5 text-blue-600 shrink-0" />
              <span className="font-medium truncate max-w-[180px] sm:max-w-[240px]">
                {att.filename}
              </span>
              {att.size > 0 && (
                <span className="text-[10px] text-slate-400 shrink-0">
                  {formatFileSize(att.size)}
                </span>
              )}
              <Download className="size-3 text-slate-400 group-hover:text-blue-600 shrink-0" />
            </a>
          ))}
        </div>
      )}
    </div>
  );
};

export const TicketDetailDrawer: React.FC<TicketDetailDrawerProps> = ({
  ticketKey,
  onClose,
  onTicketUpdated,
}) => {
  const [detail, setDetail] = useState<TicketDetail | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Request Details section state
  const [detailsOpen, setDetailsOpen] = useState(true);
  const [descExpanded, setDescExpanded] = useState(false);

  // Participants (Share / CC) state
  const [showAddParticipant, setShowAddParticipant] = useState(false);
  const [participantQuery, setParticipantQuery] = useState("");
  const [directoryChoices, setDirectoryChoices] = useState<Choice[]>([]);
  const [searchingDirectory, setSearchingDirectory] = useState(false);
  const [addingParticipant, setAddingParticipant] = useState(false);
  const [removingParticipantId, setRemovingParticipantId] = useState<
    string | null
  >(null);

  // Comment & file reply state
  const [newComment, setNewComment] = useState("");
  const [replyFiles, setReplyFiles] = useState<File[]>([]);
  const [isReplyDragActive, setIsReplyDragActive] = useState(false);
  const [submittingComment, setSubmittingComment] = useState(false);
  const [commentError, setCommentError] = useState<string | null>(null);

  // Cancellation state
  const [showCancelConfirm, setShowCancelConfirm] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [cancelError, setCancelError] = useState<string | null>(null);

  // Copy feedback
  const [copiedKey, setCopiedKey] = useState(false);
  const [copiedLink, setCopiedLink] = useState(false);

  const commentsEndRef = useRef<HTMLDivElement>(null);
  const replyFileInputRef = useRef<HTMLInputElement>(null);

  // Close on ESC
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        onClose();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [onClose]);

  // Lock body scroll while drawer is open
  useEffect(() => {
    if (ticketKey) {
      document.body.style.overflow = "hidden";
    } else {
      document.body.style.overflow = "";
    }
    return () => {
      document.body.style.overflow = "";
    };
  }, [ticketKey]);

  // Fetch ticket details when ticketKey changes
  useEffect(() => {
    if (!ticketKey) {
      return;
    }

    let ignore = false;
    const fetchDetail = async () => {
      setLoading(true);
      setError(null);
      setShowCancelConfirm(false);
      setCancelError(null);
      setDescExpanded(false);
      setShowAddParticipant(false);
      setParticipantQuery("");
      setDirectoryChoices([]);
      setReplyFiles([]);
      setCommentError(null);

      try {
        const res = await fetch(
          `/api/jsm/tickets/${encodeURIComponent(ticketKey)}`
        );
        if (!res.ok) {
          const errData = await res.json().catch(() => ({}));
          throw new Error(
            errData.error || `Error ${res.status}: ${res.statusText}`
          );
        }
        const data: TicketDetail = await res.json();
        if (!ignore) setDetail(data);
      } catch (err: unknown) {
        if (!ignore) {
          setError(
            err instanceof Error ? err.message : "Failed to load request details"
          );
        }
      } finally {
        if (!ignore) setLoading(false);
      }
    };

    void fetchDetail();

    return () => {
      ignore = true;
    };
  }, [ticketKey]);

  // Debounced user directory search for Share / CC Colleagues
  useEffect(() => {
    const q = participantQuery.trim();
    if (!showAddParticipant || q.length < 2) {
      return;
    }

    let cancelled = false;
    const timer = window.setTimeout(async () => {
      setSearchingDirectory(true);
      try {
        const res = await fetch(
          `/api/jsm/directory?type=user&query=${encodeURIComponent(q)}`
        );
        if (res.ok && !cancelled) {
          const data = (await res.json()) as { choices?: Choice[] };
          setDirectoryChoices(Array.isArray(data.choices) ? data.choices : []);
        }
      } catch {
        if (!cancelled) setDirectoryChoices([]);
      } finally {
        if (!cancelled) setSearchingDirectory(false);
      }
    }, 250);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [participantQuery, showAddParticipant]);

  const handleCopyKey = () => {
    if (!detail?.key) return;
    navigator.clipboard.writeText(detail.key);
    setCopiedKey(true);
    toast.success("Ticket ID Copied", {
      description: `${detail.key} copied to clipboard.`,
      duration: 3000,
    });
    setTimeout(() => setCopiedKey(false), 2000);
  };

  const handleCopyLink = () => {
    if (!detail?.key) return;
    const url = `${window.location.origin}/tickets?id=${encodeURIComponent(
      detail.key
    )}`;
    navigator.clipboard.writeText(url);
    setCopiedLink(true);
    toast.success("Link Copied", {
      description: "Direct ticket link copied to clipboard.",
      duration: 3000,
    });
    setTimeout(() => setCopiedLink(false), 2000);
  };

  const handleAddParticipant = async (input: {
    accountId?: string;
    email?: string;
    displayName?: string;
    avatarUrl?: string;
  }) => {
    if (!ticketKey || addingParticipant) return;
    setAddingParticipant(true);

    try {
      const res = await fetch(
        `/api/jsm/tickets/${encodeURIComponent(ticketKey)}/participant`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(input),
        }
      );
      const data = (await res.json()) as {
        error?: string;
        participant?: TicketParticipant;
      };

      if (!res.ok) {
        throw new Error(data.error || "Could not add colleague to request.");
      }

      if (data.participant && detail) {
        const added = data.participant;
        const existing = detail.participants || [];
        const alreadyInList = existing.some(
          (p) =>
            (added.accountId && p.accountId === added.accountId) ||
            (added.emailAddress &&
              p.emailAddress?.toLowerCase() ===
                added.emailAddress.toLowerCase())
        );

        if (!alreadyInList) {
          setDetail({
            ...detail,
            participants: [...existing, added],
          });
        }
      }

      setParticipantQuery("");
      setDirectoryChoices([]);
      setShowAddParticipant(false);
      toast.success("Colleague Added", {
        description: `${
          input.displayName || input.email || "Participant"
        } now receives updates on ${ticketKey}.`,
      });
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : "Failed to add participant";
      toast.error("Could Not Add Colleague", {
        description: msg,
      });
    } finally {
      setAddingParticipant(false);
    }
  };

  const handleRemoveParticipant = async (participant: TicketParticipant) => {
    if (!ticketKey || !participant.accountId || removingParticipantId) return;
    setRemovingParticipantId(participant.accountId);

    try {
      const res = await fetch(
        `/api/jsm/tickets/${encodeURIComponent(ticketKey)}/participant`,
        {
          method: "DELETE",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ accountId: participant.accountId }),
        }
      );

      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || "Failed to remove participant");
      }

      if (detail) {
        setDetail({
          ...detail,
          participants: (detail.participants || []).filter(
            (p) => p.accountId !== participant.accountId
          ),
        });
      }

      toast.success("Participant Removed", {
        description: `${participant.displayName} was removed from ${ticketKey}.`,
      });
    } catch (err) {
      toast.error("Could Not Remove Participant", {
        description:
          err instanceof Error ? err.message : "Failed to remove participant",
      });
    } finally {
      setRemovingParticipantId(null);
    }
  };

  const addFilesToReply = (incoming: FileList | File[]) => {
    const arr = Array.from(incoming);
    if (arr.length === 0) return;

    const validFiles: File[] = [];
    for (const f of arr) {
      if (f.size > 25 * 1024 * 1024) {
        toast.error("File Too Large", {
          description: `"${f.name}" exceeds the 25 MB limit.`,
        });
        continue;
      }
      validFiles.push(f);
    }

    if (validFiles.length === 0) return;

    setReplyFiles((prev) => {
      const combined = [...prev, ...validFiles];
      if (combined.length > 5) {
        toast.info("Maximum 5 Files Per Reply", {
          description: "Keeping the first 5 attached files.",
        });
        return combined.slice(0, 5);
      }
      return combined;
    });
  };

  const handleTextareaPaste = (
    e: React.ClipboardEvent<HTMLTextAreaElement>
  ) => {
    const items = e.clipboardData?.items;
    if (!items) return;

    const pastedFiles: File[] = [];
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      if (item.kind === "file") {
        const blob = item.getAsFile();
        if (blob) {
          const ext = blob.type.split("/")[1] || "png";
          const named =
            blob.name && blob.name !== "image.png"
              ? blob
              : new File(
                  [blob],
                  `screenshot-${new Date()
                    .toISOString()
                    .replace(/[:.]/g, "-")}.${ext}`,
                  { type: blob.type || "image/png" }
                );
          pastedFiles.push(named);
        }
      }
    }

    if (pastedFiles.length > 0) {
      addFilesToReply(pastedFiles);
      toast.info("Screenshot Attached", {
        description: `${pastedFiles.length} clipboard ${
          pastedFiles.length === 1 ? "file" : "files"
        } added to your reply.`,
        duration: 2500,
      });
    }
  };

  const handlePostComment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (
      !ticketKey ||
      (!newComment.trim() && replyFiles.length === 0) ||
      submittingComment
    ) {
      return;
    }

    setSubmittingComment(true);
    setCommentError(null);

    try {
      let res: Response;

      if (replyFiles.length > 0) {
        const formData = new FormData();
        formData.append("body", newComment.trim());
        if (detail?.serviceDeskId) {
          formData.append("serviceDeskId", detail.serviceDeskId);
        }
        replyFiles.forEach((file) => {
          formData.append("files", file, file.name);
        });

        res = await fetch(
          `/api/jsm/tickets/${encodeURIComponent(ticketKey)}/comment`,
          {
            method: "POST",
            body: formData,
          }
        );
      } else {
        res = await fetch(
          `/api/jsm/tickets/${encodeURIComponent(ticketKey)}/comment`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ body: newComment.trim() }),
          }
        );
      }

      const data = await res.json();

      if (!res.ok) {
        throw new Error(data.error || "Failed to post reply");
      }

      if (data.comment && detail) {
        const returnedAttachments: TicketAttachment[] = Array.isArray(
          data.attachments
        )
          ? data.attachments
          : [];
        const existingAttachments = detail.attachments || [];
        const existingIds = new Set(existingAttachments.map((a) => a.id));
        const mergedAttachments = [
          ...existingAttachments,
          ...returnedAttachments.filter((a) => !existingIds.has(a.id)),
        ];

        setDetail({
          ...detail,
          attachments: mergedAttachments,
          comments: [...(detail.comments || []), data.comment],
        });
        setNewComment("");
        setReplyFiles([]);
        toast.success("Reply Posted", {
          description:
            returnedAttachments.length > 0
              ? `Your message and ${returnedAttachments.length} attachment(s) were added.`
              : "Your message has been added to the ticket.",
          duration: 3000,
        });
        setTimeout(() => {
          commentsEndRef.current?.scrollIntoView({ behavior: "smooth" });
        }, 100);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Error posting reply";
      setCommentError(msg);
      toast.error("Could Not Post Reply", {
        description: msg,
        duration: 5000,
      });
    } finally {
      setSubmittingComment(false);
    }
  };

  const handleCancelTicket = async () => {
    if (!ticketKey || cancelling) return;
    setCancelling(true);
    setCancelError(null);

    try {
      const res = await fetch(
        `/api/jsm/tickets/${encodeURIComponent(ticketKey)}/cancel`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
        }
      );

      const data = await res.json();

      if (!res.ok) {
        throw new Error(data.error || "Failed to cancel request");
      }

      const newStatus = data.status || "Canceled";
      const isReqOnly = Boolean(data.cancellationRequested);

      if (detail) {
        const updatedComments = isReqOnly
          ? [
              ...(detail.comments || []),
              {
                id: `cancel-${Date.now()}`,
                author: {
                  displayName: "You (Reporter)",
                  isAgent: false,
                },
                body: "⚠️ [Cancellation Request] The reporter has requested to cancel this request as it is no longer needed.",
                created: new Date().toISOString(),
                isPublic: true,
              },
            ]
          : detail.comments;

        setDetail({
          ...detail,
          status: newStatus,
          statusCategory: isReqOnly ? "INDETERMINATE" : "CANCELED",
          comments: updatedComments,
          updated: new Date().toISOString(),
        });
      }

      setShowCancelConfirm(false);

      if (isReqOnly) {
        toast.info("Cancellation Requested", {
          description: `Cancellation request for ${ticketKey} has been recorded and forwarded to the support team.`,
          duration: 6000,
        });
      } else {
        toast.success("Ticket Canceled", {
          description: `Ticket ${ticketKey} has been successfully canceled and withdrawn.`,
          duration: 6000,
        });
      }

      if (onTicketUpdated) {
        onTicketUpdated(ticketKey, newStatus, isReqOnly);
      }
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : "Failed to cancel request";
      setCancelError(msg);
      toast.error("Cancellation Failed", {
        description: msg,
        duration: 6000,
      });
    } finally {
      setCancelling(false);
    }
  };

  const statusStyle = detail
    ? getStatusStyle(detail.status, detail.statusCategory)
    : null;

  const lowerStatus = (detail?.status || "").toLowerCase();
  const isCanceled =
    !lowerStatus.includes("cancellation requested") &&
    (statusStyle?.categoryKey === "canceled" ||
      lowerStatus.includes("cancel") ||
      lowerStatus.includes("withdraw"));

  const isClosed =
    statusStyle?.categoryKey === "done" ||
    statusStyle?.categoryKey === "canceled" ||
    isCanceled;

  const workflowSteps = detail ? buildDynamicWorkflowSteps(detail) : [];

  const hasSubmittedDetails = Boolean(
    detail &&
      (detail.descriptionHtml ||
        detail.description ||
        (detail.requestFields && detail.requestFields.length > 0) ||
        (detail.attachments && detail.attachments.length > 0))
  );

  const isValidTypedEmail = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(
    participantQuery.trim()
  );

  const existingParticipantKeys = new Set(
    (detail?.participants || []).flatMap((p) =>
      [p.accountId, p.emailAddress?.toLowerCase()].filter(
        (v): v is string => Boolean(v)
      )
    )
  );

  const filteredDirectoryChoices = directoryChoices.filter((c) => {
    const id = c.accountId || c.id || "";
    const em = c.email?.toLowerCase() || "";
    if (id && existingParticipantKeys.has(id)) return false;
    if (em && existingParticipantKeys.has(em)) return false;
    return true;
  });

  if (!ticketKey) return null;

  return (
    <div className="fixed inset-0 z-50 flex justify-end">
      {/* Backdrop */}
      <div
        className="fixed inset-0 bg-slate-900/40 backdrop-blur-xs transition-opacity animate-fade-in"
        onClick={onClose}
        aria-hidden="true"
      />

      {/* Drawer Panel */}
      <div
        role="dialog"
        aria-modal="true"
        aria-label={`Ticket ${ticketKey || "Details"}`}
        className="relative z-50 w-full max-w-2xl xl:max-w-3xl bg-white shadow-2xl flex flex-col h-full border-l border-slate-200/80 animate-slide-in-right overflow-hidden focus:outline-none"
      >
        {/* Top Header Bar */}
        <div className="px-6 py-4 border-b border-slate-200/80 flex items-center justify-between gap-4 bg-slate-50/50 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            {detail ? (
              <>
                <button
                  type="button"
                  onClick={handleCopyKey}
                  className="group flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-slate-100 hover:bg-slate-200/80 border border-slate-200 text-xs font-bold font-mono text-slate-800 transition-colors cursor-pointer"
                  title="Click to copy ticket key"
                >
                  <span>{detail.key}</span>
                  {copiedKey ? (
                    <Check className="size-3 text-emerald-600" />
                  ) : (
                    <Copy className="size-3 text-slate-400 group-hover:text-slate-600" />
                  )}
                </button>

                <StatusBadge
                  status={detail.status}
                  statusCategory={detail.statusCategory}
                />

                {detail.priority && (
                  <PriorityChip priority={detail.priority?.name || "Medium"} />
                )}
              </>
            ) : (
              <span className="text-sm font-bold text-slate-700">
                {ticketKey || "Ticket Detail"}
              </span>
            )}
          </div>

          <div className="flex items-center gap-1">
            {detail?.portalUrl && (
              <a
                href={detail.portalUrl}
                target="_blank"
                rel="noreferrer"
                className="p-2 rounded-lg text-slate-400 hover:text-blue-600 hover:bg-blue-50 transition-colors"
                title="Open in Atlassian Customer Portal"
              >
                <ExternalLink className="size-4" />
              </a>
            )}

            <button
              type="button"
              onClick={handleCopyLink}
              className="p-2 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 transition-colors cursor-pointer"
              title="Copy shareable link"
            >
              {copiedLink ? (
                <Check className="size-4 text-emerald-600" />
              ) : (
                <Share2 className="size-4" />
              )}
            </button>

            <button
              type="button"
              onClick={onClose}
              className="p-2 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 transition-colors cursor-pointer"
              title="Close drawer (Esc)"
            >
              <X className="size-4" />
            </button>
          </div>
        </div>

        {/* Drawer Body Scroll Area */}
        <div className="flex-1 overflow-y-auto px-6 py-6 space-y-6">
          {loading ? (
            <div className="space-y-6 animate-pulse py-4">
              <div className="h-7 bg-slate-200 rounded-lg w-3/4" />
              <div className="h-4 bg-slate-100 rounded w-1/2" />
              <div className="h-24 bg-slate-100 rounded-xl w-full" />
              <div className="grid grid-cols-2 gap-3">
                <div className="h-20 bg-slate-100 rounded-xl" />
                <div className="h-20 bg-slate-100 rounded-xl" />
              </div>
              <div className="h-40 bg-slate-100 rounded-xl" />
            </div>
          ) : error ? (
            <div className="p-6 text-center space-y-3">
              <div className="size-12 rounded-full bg-rose-50 text-rose-600 flex items-center justify-center mx-auto">
                <AlertCircle className="size-6" />
              </div>
              <p className="font-bold text-slate-800 text-sm">
                Unable to load request
              </p>
              <p className="text-xs text-slate-500 max-w-sm mx-auto">{error}</p>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => {
                  setError(null);
                  setLoading(true);
                  fetch(
                    `/api/jsm/tickets/${encodeURIComponent(ticketKey || "")}`
                  )
                    .then((r) => r.json())
                    .then((d) => setDetail(d))
                    .catch((e) => setError(e.message))
                    .finally(() => setLoading(false));
                }}
              >
                Retry
              </Button>
            </div>
          ) : detail ? (
            <>
              {/* Summary Title & Core Metadata */}
              <div className="space-y-2">
                <h1 className="text-xl sm:text-2xl font-extrabold text-slate-900 tracking-tight leading-snug">
                  {detail.summary}
                </h1>
                <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
                  <span className="font-semibold text-slate-700">
                    {detail.projectName || "General Service Desk"}
                  </span>
                  <span>•</span>
                  <span className="font-medium text-blue-700 bg-blue-50 border border-blue-200/70 px-2 py-0.5 rounded-md">
                    {detail.type || "Service Request"}
                  </span>
                  {detail.created && (
                    <>
                      <span>•</span>
                      <span title={formatFullDate(detail.created)}>
                        Opened {formatRelativeTime(detail.created)}
                      </span>
                    </>
                  )}
                  {(detail.clientName || detail.organization) && (
                    <>
                      <span>•</span>
                      <ClientBadge
                        clientName={detail.clientName || detail.organization}
                      />
                    </>
                  )}
                </div>
              </div>

              {/* Dynamic Progression Stepper */}
              <Card className="p-4 sm:p-5 bg-white border border-slate-200/90 rounded-2xl shadow-xs space-y-4">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <p className="text-xs font-bold text-slate-900 uppercase tracking-wider">
                      Workflow Progress
                    </p>
                    <Badge
                      variant="secondary"
                      className={cn(
                        "px-2 py-0.5 rounded-full text-[11px] font-semibold border",
                        statusStyle?.bg || "bg-slate-100 text-slate-700"
                      )}
                    >
                      {detail.status}
                    </Badge>
                  </div>
                  {detail.updated && (
                    <span className="text-[11px] text-slate-400">
                      Updated {formatShortDate(detail.updated)}
                    </span>
                  )}
                </div>

                {/* Stepper Flow Nodes */}
                <div className="relative pt-1 pb-1">
                  <div className="flex items-start justify-between w-full">
                    {workflowSteps.map((step, idx) => {
                      const isLast = idx === workflowSteps.length - 1;
                      const nextStep = workflowSteps[idx + 1];

                      const isWaiting =
                        step.label.toLowerCase().includes("customer") ||
                        step.label.toLowerCase().includes("manager") ||
                        step.label.toLowerCase().includes("approval");

                      return (
                        <div
                          key={step.id}
                          className="flex-1 flex flex-col items-center relative text-center group min-w-0"
                        >
                          {!isLast && (
                            <div
                              className={cn(
                                "absolute top-4 left-1/2 w-full h-[2px] -z-0 transition-all",
                                step.state === "completed" &&
                                  nextStep?.state === "completed"
                                  ? "bg-emerald-500"
                                  : step.state === "completed" &&
                                    nextStep?.state === "canceled"
                                  ? "bg-rose-400 border-t-2 border-dashed border-rose-300"
                                  : step.state === "completed" &&
                                    nextStep?.state === "current"
                                  ? "bg-linear-to-r from-emerald-500 to-blue-500"
                                  : "bg-slate-200"
                              )}
                            />
                          )}

                          <div
                            className={cn(
                              "size-8 rounded-full flex items-center justify-center font-bold text-xs transition-all relative z-10 border-2",
                              step.state === "completed" &&
                                "bg-emerald-500 border-emerald-500 text-white shadow-xs shadow-emerald-500/30",
                              step.state === "current" &&
                                (isWaiting
                                  ? "bg-amber-500 border-amber-500 text-white ring-4 ring-amber-100 animate-pulse"
                                  : "bg-blue-600 border-blue-600 text-white ring-4 ring-blue-100 shadow-xs shadow-blue-500/30"),
                              step.state === "canceled" &&
                                "bg-rose-600 border-rose-600 text-white ring-4 ring-rose-100 shadow-xs shadow-rose-500/30",
                              step.state === "upcoming" &&
                                "bg-white border-slate-200 text-slate-400"
                            )}
                          >
                            {step.state === "completed" && (
                              <Check className="size-4 stroke-[3]" />
                            )}
                            {step.state === "current" &&
                              (isWaiting ? (
                                <Clock className="size-4" />
                              ) : (
                                <span className="size-2 rounded-full bg-white animate-ping" />
                              ))}
                            {step.state === "canceled" && (
                              <X className="size-4 stroke-[3]" />
                            )}
                            {step.state === "upcoming" && (
                              <span className="text-[11px] font-semibold">
                                {idx + 1}
                              </span>
                            )}
                          </div>

                          <span
                            className={cn(
                              "mt-2 text-xs font-semibold px-1 leading-tight wrap-break-word line-clamp-2",
                              step.state === "completed" && "text-slate-800",
                              step.state === "current" &&
                                (isWaiting
                                  ? "text-amber-800 font-bold"
                                  : "text-blue-700 font-bold"),
                              step.state === "canceled" &&
                                "text-rose-700 font-bold",
                              step.state === "upcoming" &&
                                "text-slate-400 font-normal"
                            )}
                          >
                            {step.label}
                          </span>

                          {step.date && (
                            <span className="text-[10px] text-slate-400 mt-0.5">
                              {formatShortDate(step.date)}
                            </span>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              </Card>

              {/* Original Request Description, Form Answers & Attachments */}
              {hasSubmittedDetails && (
                <Card className="bg-white border border-slate-200/90 rounded-2xl shadow-xs overflow-hidden">
                  <button
                    type="button"
                    onClick={() => setDetailsOpen((prev) => !prev)}
                    className="w-full px-4 sm:px-5 py-3.5 flex items-center justify-between text-left hover:bg-slate-50/70 transition-colors cursor-pointer"
                  >
                    <div className="flex items-center gap-2">
                      <FileText className="size-4 text-blue-600" />
                      <span className="text-xs font-bold text-slate-900 uppercase tracking-wider">
                        Request Details & Attachments
                      </span>
                      {detail.attachments && detail.attachments.length > 0 && (
                        <Badge
                          variant="secondary"
                          className="text-[10px] font-mono px-1.5 py-0 h-4 rounded-full bg-slate-100 text-slate-700 border border-slate-200"
                        >
                          {detail.attachments.length}{" "}
                          {detail.attachments.length === 1 ? "file" : "files"}
                        </Badge>
                      )}
                    </div>
                    <ChevronDown
                      className={cn(
                        "size-4 text-slate-400 transition-transform duration-200",
                        detailsOpen ? "rotate-180" : ""
                      )}
                    />
                  </button>

                  {detailsOpen && (
                    <div className="px-4 sm:px-5 pb-4 sm:pb-5 pt-2 border-t border-slate-100 space-y-4">
                      {/* Original Description */}
                      {(detail.descriptionHtml || detail.description) && (
                        <div className="space-y-1.5">
                          <p className="text-[11px] font-bold uppercase tracking-wider text-slate-400">
                            Submitted Description
                          </p>
                          <div className="p-3.5 rounded-xl bg-slate-50/80 border border-slate-200/70 text-xs text-slate-700 leading-relaxed">
                            <div
                              className={cn(
                                "relative overflow-hidden wrap-break-word",
                                (detail.description?.length || 0) > 550 &&
                                  !descExpanded &&
                                  "max-h-48"
                              )}
                            >
                              {detail.descriptionHtml ? (
                                <div
                                  className="space-y-2 [&_p]:leading-relaxed [&_ul]:list-disc [&_ul]:pl-4 [&_ul]:space-y-1 [&_ol]:list-decimal [&_ol]:pl-4 [&_ol]:space-y-1 [&_a]:text-blue-600 [&_a]:underline [&_a]:font-medium [&_blockquote]:border-l-2 [&_blockquote]:border-slate-300 [&_blockquote]:pl-3 [&_blockquote]:text-slate-600 [&_pre]:bg-slate-900 [&_pre]:text-slate-100 [&_pre]:p-2.5 [&_pre]:rounded-lg [&_pre]:overflow-x-auto [&_code]:bg-slate-200/70 [&_code]:px-1 [&_code]:py-0.5 [&_code]:rounded [&_code]:font-mono [&_pre_code]:bg-transparent [&_pre_code]:p-0 [&_table]:w-full [&_table]:border-collapse [&_th]:bg-slate-100 [&_th]:border [&_th]:border-slate-200 [&_th]:p-1.5 [&_th]:text-left [&_td]:border [&_td]:border-slate-200 [&_td]:p-1.5 [&_img]:max-w-full [&_img]:rounded-lg [&_img]:border [&_img]:border-slate-200 [&_img]:my-1.5 [&_.jira-mention]:inline-flex [&_.jira-mention]:items-center [&_.jira-mention]:px-1.5 [&_.jira-mention]:py-0.5 [&_.jira-mention]:rounded-md [&_.jira-mention]:bg-blue-100/80 [&_.jira-mention]:text-blue-700 [&_.jira-mention]:font-semibold"
                                  dangerouslySetInnerHTML={{
                                    __html: detail.descriptionHtml,
                                  }}
                                />
                              ) : (
                                <div className="whitespace-pre-wrap">
                                  {detail.description}
                                </div>
                              )}

                              {(detail.description?.length || 0) > 550 &&
                                !descExpanded && (
                                  <div className="pointer-events-none absolute inset-x-0 bottom-0 h-12 bg-linear-to-t from-slate-50 to-transparent" />
                                )}
                            </div>

                            {(detail.description?.length || 0) > 550 && (
                              <button
                                type="button"
                                onClick={() =>
                                  setDescExpanded((prev) => !prev)
                                }
                                className="block mt-2 text-xs font-semibold text-blue-600 hover:text-blue-700 cursor-pointer"
                              >
                                {descExpanded
                                  ? "Show less"
                                  : "Show full description"}
                              </button>
                            )}
                          </div>
                        </div>
                      )}

                      {/* Submitted Form Field Answers */}
                      {detail.requestFields &&
                        detail.requestFields.length > 0 && (
                          <div className="space-y-2">
                            <p className="text-[11px] font-bold uppercase tracking-wider text-slate-400">
                              Form Answers
                            </p>
                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                              {detail.requestFields.map((field) => (
                                <div
                                  key={field.fieldId}
                                  className="p-3 rounded-xl bg-slate-50/70 border border-slate-200/70 space-y-0.5"
                                >
                                  <p className="text-[11px] font-semibold text-slate-400 truncate">
                                    {field.label}
                                  </p>
                                  <p className="text-xs font-semibold text-slate-800 whitespace-pre-wrap wrap-break-word">
                                    {field.value}
                                  </p>
                                </div>
                              ))}
                            </div>
                          </div>
                        )}

                      {/* Attachments */}
                      {detail.attachments && detail.attachments.length > 0 && (
                        <div className="space-y-2">
                          <p className="text-[11px] font-bold uppercase tracking-wider text-slate-400 flex items-center gap-1.5">
                            <Paperclip className="size-3" />
                            <span>
                              Attachments ({detail.attachments.length})
                            </span>
                          </p>
                          <AttachmentList attachments={detail.attachments} />
                        </div>
                      )}
                    </div>
                  )}
                </Card>
              )}

              {/* Metadata Details Grid */}
              <div className="grid grid-cols-2 gap-3 text-xs">
                <Card className="p-3.5 bg-white border border-slate-200/80 rounded-xl space-y-1">
                  <p className="text-slate-400 text-[11px] font-semibold mb-1">
                    Client / Organization
                  </p>
                  <p className="font-bold text-slate-900">
                    {detail.clientName ||
                      detail.organization ||
                      "Direct / Internal"}
                  </p>
                  <p className="text-[10px] text-slate-400 mt-0.5">
                    Account Profile
                  </p>
                </Card>

                <Card className="p-3.5 bg-white border border-slate-200/80 rounded-xl space-y-1">
                  <p className="text-slate-400 text-[11px] font-semibold mb-1">
                    Service Desk Space
                  </p>
                  <p className="font-bold text-slate-900">
                    {detail.projectName || "Service Desk"}
                  </p>
                  <p className="text-[10px] text-slate-400 mt-0.5">
                    Key: {detail.projectKey || "JSM"}
                  </p>
                </Card>

                <Card className="p-3.5 bg-white border border-slate-200/80 rounded-xl space-y-1">
                  <p className="text-slate-400 text-[11px] font-semibold mb-1">
                    Priority
                  </p>
                  <div className="pt-0.5">
                    <PriorityChip priority={detail.priority?.name || "Medium"} />
                  </div>
                </Card>

                <Card className="p-3.5 bg-white border border-slate-200/80 rounded-xl space-y-1">
                  <p className="text-slate-400 text-[11px] font-semibold mb-1">
                    Created
                  </p>
                  <p className="font-semibold text-slate-800">
                    {detail.created ? formatFullDate(detail.created) : "Recent"}
                  </p>
                  <p className="text-[10px] text-slate-400 mt-0.5">
                    {detail.created ? formatRelativeTime(detail.created) : ""}
                  </p>
                </Card>

                <Card className="p-3.5 bg-white border border-slate-200/80 rounded-xl space-y-1">
                  <p className="text-slate-400 text-[11px] font-semibold mb-1">
                    Reporter
                  </p>
                  <div className="flex items-center gap-2 pt-0.5">
                    <Avatar className="size-6 text-xs">
                      <AvatarImage src={detail.reporter?.avatarUrl} />
                      <AvatarFallback className="bg-slate-100 text-slate-700 text-[10px]">
                        {detail.reporter?.displayName?.charAt(0) || "U"}
                      </AvatarFallback>
                    </Avatar>
                    <span className="font-semibold text-slate-800 text-xs truncate">
                      {detail.reporter?.displayName || "You"}
                    </span>
                  </div>
                </Card>

                <Card className="p-3.5 bg-white border border-slate-200/80 rounded-xl space-y-1">
                  <p className="text-slate-400 text-[11px] font-semibold mb-1">
                    Assigned Agent
                  </p>
                  <div className="flex items-center gap-2 pt-0.5">
                    <Avatar className="size-6 text-xs">
                      <AvatarImage src={detail.assignee?.avatarUrl} />
                      <AvatarFallback className="bg-blue-100 text-blue-700 text-[10px]">
                        {detail.assignee?.displayName?.charAt(0) || "A"}
                      </AvatarFallback>
                    </Avatar>
                    <span className="font-semibold text-slate-800 text-xs truncate">
                      {detail.assignee?.displayName ||
                        "Triage Queue / Unassigned"}
                    </span>
                  </div>
                </Card>
              </div>

              {/* Share / CC Colleagues (Request Participants) */}
              <Card className="p-4 bg-white border border-slate-200/90 rounded-2xl shadow-xs space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Users className="size-4 text-blue-600" />
                    <span className="text-xs font-bold text-slate-900">
                      Shared With / CC Colleagues
                    </span>
                    <Badge
                      variant="secondary"
                      className="text-[10px] font-mono px-1.5 py-0 h-4 rounded-full bg-slate-100 text-slate-600"
                    >
                      {detail.participants?.length || 0}
                    </Badge>
                  </div>

                  {!isClosed && (
                    <Button
                      type="button"
                      variant={showAddParticipant ? "secondary" : "outline"}
                      size="sm"
                      onClick={() =>
                        setShowAddParticipant((prev) => !prev)
                      }
                      className="h-7 px-2.5 text-xs font-semibold rounded-lg gap-1.5 cursor-pointer"
                    >
                      <UserPlus className="size-3.5 text-blue-600" />
                      <span>
                        {showAddParticipant ? "Close" : "Add Colleague"}
                      </span>
                    </Button>
                  )}
                </div>

                {/* Current Participants Chips */}
                {detail.participants && detail.participants.length > 0 ? (
                  <div className="flex flex-wrap gap-2">
                    {detail.participants.map((p, idx) => {
                      const key = p.accountId || p.emailAddress || `${p.displayName}-${idx}`;
                      const isRemoving =
                        Boolean(p.accountId) &&
                        removingParticipantId === p.accountId;

                      return (
                        <div
                          key={key}
                          className="inline-flex items-center gap-2 pl-1.5 pr-2.5 py-1 rounded-xl bg-slate-50 border border-slate-200 text-xs text-slate-800"
                          title={p.emailAddress || p.displayName}
                        >
                          <Avatar className="size-5 text-[10px]">
                            <AvatarImage src={p.avatarUrl} />
                            <AvatarFallback className="bg-blue-100 text-blue-700 font-bold text-[10px]">
                              {p.displayName.charAt(0).toUpperCase()}
                            </AvatarFallback>
                          </Avatar>
                          <span className="font-medium truncate max-w-[160px]">
                            {p.displayName}
                          </span>
                          {!isClosed && p.accountId && (
                            <button
                              type="button"
                              disabled={isRemoving}
                              onClick={() => handleRemoveParticipant(p)}
                              className="text-slate-400 hover:text-rose-600 transition-colors cursor-pointer disabled:opacity-50"
                              title={`Remove ${p.displayName}`}
                            >
                              {isRemoving ? (
                                <Loader2 className="size-3 animate-spin" />
                              ) : (
                                <X className="size-3" />
                              )}
                            </button>
                          )}
                        </div>
                      );
                    })}
                  </div>
                ) : (
                  !showAddParticipant && (
                    <p className="text-[11px] text-slate-400">
                      Only you and the support team are currently on this request.
                    </p>
                  )
                )}

                {/* Add Participant Search & Email Box */}
                {showAddParticipant && !isClosed && (
                  <div className="pt-1 space-y-2">
                    <div className="flex items-center gap-2">
                      <div className="relative flex-1">
                        <Search className="size-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                        <Input
                          type="text"
                          value={participantQuery}
                          onChange={(e) => {
                            const val = e.target.value;
                            setParticipantQuery(val);
                            if (val.trim().length < 2) {
                              setDirectoryChoices([]);
                            }
                          }}
                          onKeyDown={(e) => {
                            if (e.key === "Enter" && isValidTypedEmail) {
                              e.preventDefault();
                              void handleAddParticipant({
                                email: participantQuery.trim(),
                              });
                            }
                          }}
                          placeholder="Search colleague by name or enter email address..."
                          className="pl-8 pr-8 h-8 text-xs rounded-xl bg-slate-50 focus-visible:bg-white"
                          disabled={addingParticipant}
                        />
                        {searchingDirectory && (
                          <Loader2 className="size-3.5 text-blue-600 animate-spin absolute right-2.5 top-1/2 -translate-y-1/2" />
                        )}
                      </div>

                      {isValidTypedEmail && (
                        <Button
                          type="button"
                          size="sm"
                          disabled={addingParticipant}
                          onClick={() =>
                            handleAddParticipant({
                              email: participantQuery.trim(),
                            })
                          }
                          className="h-8 px-3 text-xs rounded-xl cursor-pointer"
                        >
                          {addingParticipant ? "Adding..." : "Add Email"}
                        </Button>
                      )}
                    </div>

                    {/* Directory Autocomplete Results */}
                    {filteredDirectoryChoices.length > 0 && (
                      <div className="max-h-44 overflow-y-auto rounded-xl border border-slate-200 bg-white divide-y divide-slate-100 shadow-sm">
                        {filteredDirectoryChoices.map((choice) => {
                          const cId =
                            choice.accountId || choice.id || choice.value || "";
                          const cName =
                            choice.label || choice.name || choice.email || cId;

                          return (
                            <button
                              key={cId}
                              type="button"
                              disabled={addingParticipant}
                              onClick={() =>
                                handleAddParticipant({
                                  accountId: choice.accountId || choice.id,
                                  email: choice.email,
                                  displayName: cName,
                                  avatarUrl: choice.avatarUrl,
                                })
                              }
                              className="w-full px-3 py-2 flex items-center justify-between gap-2 text-left hover:bg-blue-50/60 transition-colors cursor-pointer disabled:opacity-50"
                            >
                              <div className="flex items-center gap-2.5 min-w-0">
                                <Avatar className="size-6 text-[10px]">
                                  <AvatarImage src={choice.avatarUrl} />
                                  <AvatarFallback className="bg-blue-100 text-blue-700 font-bold text-[10px]">
                                    {cName.charAt(0).toUpperCase()}
                                  </AvatarFallback>
                                </Avatar>
                                <div className="min-w-0">
                                  <p className="text-xs font-semibold text-slate-800 truncate">
                                    {cName}
                                  </p>
                                  {choice.email && (
                                    <p className="text-[10px] text-slate-400 truncate">
                                      {choice.email}
                                    </p>
                                  )}
                                </div>
                              </div>
                              <span className="text-[11px] font-semibold text-blue-600 shrink-0">
                                + CC
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </div>
                )}
              </Card>

              <Separator className="my-2 bg-slate-200/80" />

              {/* Conversation Activity Thread */}
              <div className="space-y-4">
                <div className="flex items-center justify-between">
                  <h2 className="text-sm font-bold text-slate-900 flex items-center gap-2">
                    <MessageSquare className="size-4 text-slate-400" />
                    <span>Activity & Comments</span>
                  </h2>
                  <span className="text-xs text-slate-400">
                    {detail.comments?.length || 0} messages
                  </span>
                </div>

                <div className="space-y-3">
                  {detail.comments && detail.comments.length > 0 ? (
                    detail.comments.map((comment) => (
                      <Card
                        key={comment.id}
                        className={cn(
                          "p-4 rounded-xl space-y-2.5 border transition-all text-xs",
                          comment.author.isAgent
                            ? "bg-blue-50/50 border-blue-200/80"
                            : "bg-white border-slate-200/80"
                        )}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-2">
                            <Avatar className="size-6 text-xs">
                              <AvatarImage src={comment.author.avatarUrl} />
                              <AvatarFallback
                                className={cn(
                                  "text-[10px] font-bold",
                                  comment.author.isAgent
                                    ? "bg-blue-600 text-white"
                                    : "bg-slate-200 text-slate-700"
                                )}
                              >
                                {comment.author.displayName.charAt(0)}
                              </AvatarFallback>
                            </Avatar>
                            <span className="font-bold text-slate-900 text-xs">
                              {comment.author.displayName}
                            </span>
                            {comment.author.isAgent && (
                              <Badge
                                variant="secondary"
                                className="px-1.5 py-0 text-[10px] font-semibold bg-blue-100 text-blue-700 border-blue-200"
                              >
                                Support Agent
                              </Badge>
                            )}
                          </div>
                          <span className="text-[11px] text-slate-400">
                            {formatRelativeTime(comment.created)}
                          </span>
                        </div>
                        {comment.bodyHtml ? (
                          <div
                            className="text-slate-700 leading-relaxed text-xs pl-8 wrap-break-word space-y-1.5 [&_p]:leading-relaxed [&_ul]:list-disc [&_ul]:pl-4 [&_ol]:list-decimal [&_ol]:pl-4 [&_a]:text-blue-600 [&_a]:underline [&_blockquote]:border-l-2 [&_blockquote]:border-slate-300 [&_blockquote]:pl-3 [&_pre]:bg-slate-900 [&_pre]:text-slate-100 [&_pre]:p-2 [&_pre]:rounded-lg [&_pre]:overflow-x-auto [&_code]:bg-slate-200/70 [&_code]:px-1 [&_code]:rounded [&_pre_code]:bg-transparent [&_img]:max-w-full [&_img]:rounded-lg [&_img]:border [&_img]:border-slate-200 [&_.jira-mention]:inline-flex [&_.jira-mention]:px-1.5 [&_.jira-mention]:py-0.5 [&_.jira-mention]:rounded-md [&_.jira-mention]:bg-blue-100/80 [&_.jira-mention]:text-blue-700 [&_.jira-mention]:font-semibold"
                            dangerouslySetInnerHTML={{
                              __html: comment.bodyHtml,
                            }}
                          />
                        ) : (
                          <p className="text-slate-700 whitespace-pre-wrap leading-relaxed text-xs pl-8">
                            {comment.body}
                          </p>
                        )}
                        {comment.attachments &&
                          comment.attachments.length > 0 && (
                            <div className="pl-8 pt-1">
                              <AttachmentList
                                attachments={comment.attachments}
                                compact
                              />
                            </div>
                          )}
                      </Card>
                    ))
                  ) : (
                    <div className="p-6 text-center border border-dashed border-slate-200 rounded-xl bg-slate-50/50">
                      <p className="text-xs text-slate-400">
                        No comments or customer updates on this ticket yet.
                      </p>
                    </div>
                  )}
                  <div ref={commentsEndRef} />
                </div>

                {/* Reply Form with Drag-and-Drop, File Picker & Clipboard Screenshot Paste */}
                {!isClosed ? (
                  <form onSubmit={handlePostComment} className="pt-2">
                    <div
                      onDragOver={(e) => {
                        e.preventDefault();
                        setIsReplyDragActive(true);
                      }}
                      onDragLeave={() => setIsReplyDragActive(false)}
                      onDrop={(e) => {
                        e.preventDefault();
                        setIsReplyDragActive(false);
                        if (e.dataTransfer.files?.length) {
                          addFilesToReply(e.dataTransfer.files);
                        }
                      }}
                      className={cn(
                        "space-y-2.5 rounded-2xl border p-3 transition-colors",
                        isReplyDragActive
                          ? "border-blue-500 bg-blue-50/40 ring-2 ring-blue-500/15"
                          : "border-slate-200/90 bg-slate-50/40 focus-within:bg-white focus-within:border-slate-300"
                      )}
                    >
                      <Textarea
                        value={newComment}
                        onChange={(e) => setNewComment(e.target.value)}
                        onPaste={handleTextareaPaste}
                        placeholder="Add a reply, drop files here, or paste a screenshot (Ctrl+V)..."
                        rows={3}
                        className="w-full text-xs rounded-xl border-0 bg-transparent shadow-none focus-visible:ring-0 p-1 resize-none"
                        disabled={submittingComment}
                      />

                      {/* Attached Files Preview Chips */}
                      {replyFiles.length > 0 && (
                        <div className="flex flex-wrap gap-1.5 pt-1 border-t border-slate-100">
                          {replyFiles.map((file, idx) => {
                            const isImg = file.type.startsWith("image/");
                            return (
                              <div
                                key={`${file.name}-${idx}`}
                                className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-white border border-slate-200 text-xs text-slate-700 shadow-2xs"
                              >
                                {isImg ? (
                                  <ImageIcon className="size-3.5 text-blue-600 shrink-0" />
                                ) : (
                                  <Paperclip className="size-3.5 text-blue-600 shrink-0" />
                                )}
                                <span className="truncate max-w-[160px] font-medium">
                                  {file.name}
                                </span>
                                <span className="text-[10px] text-slate-400 shrink-0">
                                  ({formatFileSize(file.size)})
                                </span>
                                <button
                                  type="button"
                                  onClick={() =>
                                    setReplyFiles((prev) =>
                                      prev.filter((_, i) => i !== idx)
                                    )
                                  }
                                  disabled={submittingComment}
                                  className="text-slate-400 hover:text-rose-600 cursor-pointer ml-0.5"
                                  title={`Remove ${file.name}`}
                                >
                                  <X className="size-3" />
                                </button>
                              </div>
                            );
                          })}
                        </div>
                      )}

                      {commentError && (
                        <p className="text-xs text-rose-600 font-medium px-1">
                          {commentError}
                        </p>
                      )}

                      <div className="flex flex-wrap justify-between items-center gap-2 pt-1 border-t border-slate-200/60">
                        <div className="flex items-center gap-2">
                          <input
                            ref={replyFileInputRef}
                            type="file"
                            multiple
                            className="sr-only"
                            onChange={(e) => {
                              if (e.target.files?.length) {
                                addFilesToReply(e.target.files);
                                e.target.value = "";
                              }
                            }}
                          />
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            disabled={submittingComment}
                            onClick={() => replyFileInputRef.current?.click()}
                            className="h-7 px-2.5 text-xs rounded-lg gap-1.5 bg-white cursor-pointer"
                            title="Attach screenshots, logs, or documents (up to 25 MB each)"
                          >
                            <Paperclip className="size-3.5 text-slate-500" />
                            <span>Attach Files</span>
                          </Button>
                          <span className="text-[11px] text-slate-400 hidden sm:inline">
                            Visible to support agents & CC&rsquo;d colleagues
                          </span>
                        </div>

                        <Button
                          type="submit"
                          size="sm"
                          disabled={
                            (!newComment.trim() && replyFiles.length === 0) ||
                            submittingComment
                          }
                          className="cursor-pointer gap-1.5 rounded-xl"
                        >
                          {submittingComment ? (
                            <Loader2 className="size-3.5 animate-spin" />
                          ) : (
                            <Send className="size-3.5" />
                          )}
                          <span>
                            {submittingComment ? "Posting..." : "Send Reply"}
                          </span>
                        </Button>
                      </div>
                    </div>
                  </form>
                ) : (
                  <div className="p-3 rounded-xl bg-slate-50 border border-slate-200/80 text-center">
                    <p className="text-xs text-slate-500">
                      This ticket is {detail.status.toLowerCase()}. Further
                      replies are closed.
                    </p>
                  </div>
                )}
              </div>

              {/* Cancel Request Section UI */}
              {!isClosed ? (
                <div className="p-4 sm:p-5 rounded-2xl border border-rose-200/90 bg-rose-50/40 space-y-3 mt-6">
                  {!showCancelConfirm ? (
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                      <div className="flex items-start gap-3">
                        <div className="size-9 rounded-xl bg-rose-100 text-rose-700 flex items-center justify-center shrink-0 mt-0.5 shadow-2xs">
                          <Ban className="size-4.5" />
                        </div>
                        <div>
                          <p className="text-xs font-bold text-rose-950">
                            Cancel or Withdraw Request
                          </p>
                          <p className="text-[11px] text-rose-700/80 mt-0.5 leading-relaxed">
                            If this request is no longer needed, you can withdraw
                            it from the active queue.
                          </p>
                        </div>
                      </div>

                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() => {
                          setCancelError(null);
                          setShowCancelConfirm(true);
                        }}
                        className="cursor-pointer border-rose-300 text-rose-700 hover:bg-rose-100/70 hover:text-rose-800 font-semibold shrink-0"
                      >
                        Cancel Request
                      </Button>
                    </div>
                  ) : (
                    <div className="p-4 rounded-xl bg-white border border-rose-200 shadow-xs space-y-3">
                      <div className="flex items-start gap-3">
                        <div className="size-8 rounded-lg bg-rose-100 text-rose-700 flex items-center justify-center shrink-0 mt-0.5">
                          <AlertTriangle className="size-4" />
                        </div>
                        <div>
                          <p className="text-xs font-bold text-slate-900">
                            Confirm Cancellation for {ticketKey}?
                          </p>
                          <p className="text-[11px] text-slate-500 mt-0.5 leading-relaxed">
                            Are you sure you want to cancel this ticket? The
                            assigned specialist will be notified and this
                            request will be closed.
                          </p>
                        </div>
                      </div>

                      <div className="flex items-center justify-end gap-2 pt-1 border-t border-slate-100">
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          onClick={() => {
                            setCancelError(null);
                            setShowCancelConfirm(false);
                          }}
                          disabled={cancelling}
                          className="cursor-pointer text-slate-600 hover:bg-slate-100 text-xs"
                        >
                          No, Keep It
                        </Button>
                        <Button
                          type="button"
                          variant="destructive"
                          size="sm"
                          onClick={handleCancelTicket}
                          disabled={cancelling}
                          className="cursor-pointer bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold flex items-center gap-1.5"
                        >
                          {cancelling ? (
                            <>
                              <Loader2 className="size-3.5 animate-spin" />
                              <span>Cancelling...</span>
                            </>
                          ) : (
                            <>
                              <XCircle className="size-3.5" />
                              <span>Yes, Confirm Cancellation</span>
                            </>
                          )}
                        </Button>
                      </div>
                    </div>
                  )}

                  {cancelError && (
                    <div className="p-2.5 rounded-lg bg-rose-100/80 border border-rose-300 text-rose-800 text-xs flex items-center gap-2">
                      <AlertCircle className="size-4 shrink-0 text-rose-600" />
                      <span>{cancelError}</span>
                    </div>
                  )}
                </div>
              ) : isCanceled ? (
                <div className="p-4 rounded-2xl border border-rose-200/90 bg-rose-50/50 flex items-center gap-3 mt-6">
                  <div className="size-8 rounded-xl bg-rose-100 text-rose-700 flex items-center justify-center shrink-0">
                    <XCircle className="size-4.5" />
                  </div>
                  <div className="flex-1 min-w-0">
                    <p className="text-xs font-bold text-rose-950">
                      Request Canceled
                    </p>
                    <p className="text-[11px] text-rose-700/80 mt-0.5">
                      This request has been withdrawn and closed. No further
                      support actions are pending.
                    </p>
                  </div>
                </div>
              ) : (
                <div className="p-4 rounded-2xl border border-emerald-200/90 bg-emerald-50/50 flex items-center gap-3 mt-6">
                  <div className="size-8 rounded-xl bg-emerald-100 text-emerald-700 flex items-center justify-center shrink-0">
                    <CheckCircle2 className="size-4.5" />
                  </div>
                  <div className="flex-1 min-w-0">
                    <p className="text-xs font-bold text-emerald-950">
                      Request Resolved
                    </p>
                    <p className="text-[11px] text-emerald-700/80 mt-0.5">
                      This ticket has been completed and verified by the support
                      team.
                    </p>
                  </div>
                </div>
              )}
            </>
          ) : null}
        </div>
      </div>
    </div>
  );
};
