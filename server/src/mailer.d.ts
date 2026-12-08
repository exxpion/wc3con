export declare function initMailer(): void;
export declare function sendVerificationCode(email: string, code: string): Promise<void>;
export declare function sendPasswordResetCode(email: string, code: string): Promise<void>;
