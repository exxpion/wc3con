type Phase = 'lobby' | 'loading' | 'loaded';
export declare class ExpBot {
    private udp;
    private tcp;
    private game;
    private pending;
    private timer;
    private hostCounterSeq;
    start(): Promise<void>;
    stop(): void;
    createGame(name: string, mapFile: string): Promise<{
        title: string;
        slots: number;
    }>;
    closeGame(): void;
    getStatus(): {
        active: boolean;
        name?: string;
        phase?: Phase;
        players?: string[];
        map?: string;
    };
    private onUdp;
    private gameInfoPacket;
    private onConnection;
    private onPotentialPacket;
    private reject;
    private acceptJoin;
    private newPid;
    private createVirtualHost;
    private deleteVirtualHost;
    private hostPid;
    private onPlayerPacket;
    private onMapSize;
    private onChat;
    private onCommand;
    private sidOf;
    private changeTeam;
    private swapSlots;
    private changeColour;
    private changeRace;
    private changeHandicap;
    private startGame;
    private tick;
    private pumpDownloads;
    private sendAllActions;
    private removePlayer;
    private send;
    private sendAll;
    private sendAllSlotInfo;
    /** Chat from the bot; `to` omitted means everyone. Uses the lobby flag before the game starts. */
    private chat;
}
export {};
