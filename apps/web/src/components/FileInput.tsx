import { useState } from "react";

interface Props {
  id: string;
  /** what the button says, in English: the native control speaks the browser's language */
  action: string;
  disabled?: boolean;
  describedBy?: string;
  onFile(file: File | undefined): void;
}

export function FileInput({ id, action, disabled, describedBy, onFile }: Props) {
  const [name, setName] = useState("");
  return (
    <span className="file">
      <input
        id={id}
        className="visually-hidden"
        type="file"
        accept="application/json,.json"
        disabled={disabled}
        aria-describedby={describedBy}
        onChange={(e) => {
          const file = e.target.files?.[0];
          setName(file?.name ?? "");
          onFile(file);
          // picking the same file again should run again
          e.target.value = "";
        }}
      />
      <label htmlFor={id} className="button-quiet">
        {action}
      </label>
      <span className="quiet">{name || "No file chosen"}</span>
    </span>
  );
}
