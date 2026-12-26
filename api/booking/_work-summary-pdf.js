const PDFDocument = require("pdfkit");
const path = require("node:path");
const colors = {ink:"#123941", muted:"#48696e", brand:"#076775", green:"#196a50",
  mint:"#eaf6f0", cool:"#f0f7f7", line:"#d8e6e6", amber:"#924811", cream:"#fff4e5"};
const dateFormat = new Intl.DateTimeFormat("en-US",{timeZone:"America/New_York",month:"long",day:"numeric",year:"numeric"});
const timeFormat = new Intl.DateTimeFormat("en-US",{timeZone:"America/New_York",hour:"numeric",minute:"2-digit"});
const duration = mins => !mins ? "0 min" : [mins>=60 && Math.floor(mins/60)+" hr",mins%60 && mins%60+" min"].filter(Boolean).join(" ");
const compact = value => String(value).normalize("NFC").replace(/\s+/gu," ").trim();

function build(summary) {
  return new Promise((resolve,reject) => {
    const doc = new PDFDocument({size:"LETTER",margin:0,bufferPages:true,autoFirstPage:false,
      info:{Title:"Cleaning Work Summary",Author:"IMAN Cleaning Service LLC"}});
    const chunks = [];
    doc.on("data",chunk=>chunks.push(chunk));
    doc.on("end",()=>resolve(Buffer.concat(chunks)));
    doc.on("error",reject);
    const c=colors, x=40, width=532, bottom=738;
    const otherFont = path.join(__dirname,"../../node_modules/@fontsource/unifont/files/unifont-latin-400-normal.woff");
    const font = (value,size,bold=false) => doc.font(/[^\x20-\x7e\u00a0-\u00ff\u2010-\u201d\u2022]/u.test(value)
      ? otherFont : bold ? "Helvetica-Bold" : "Helvetica").fontSize(size);
    const print = (value,left,y,size,color=c.ink,bold=false,right=false) => {
      const text = compact(value);
      font(text,size,bold).fillColor(color).text(text,left-(right?doc.widthOfString(text):0),y,{lineBreak:false});
    };
    // Explicit wrapping lets long room reasons continue without clipping the footer.
    function wrap(value,space,size,bold=false) {
      const lines=[];
      let line="";
      for(const word of compact(value).split(" ")) {
        const next = line ? line+" "+word : word;
        if(font(next,size,bold).widthOfString(next)<=space) {line=next;continue;}
        if(line) lines.push(line);
        line="";
        for(const letter of word) {
          const test=line+letter;
          if(line && font(test,size,bold).widthOfString(test)>space) {lines.push(line);line="";}
          line+=letter;
        }
      }
      if(line) lines.push(line);
      return lines;
    }
    const rule = y => doc.moveTo(x,y).lineTo(x+width,y).lineWidth(.6).strokeColor(c.line).stroke();
    const box = (y,h,color) => doc.roundedRect(x,y,width,h,7).fill(color);
    for (const visit of summary.visits) {
      let y;
      const {clock,rooms} = visit;
      const date = dateFormat.format(clock.start);
      const time = value => timeFormat.format(value)+(dateFormat.format(value)===date ? "" : " · "+dateFormat.format(value));
      const heading = summary.visits.length>1 ? "Visit "+visit.number+"  /  "+date : date;
      function page() {
        doc.addPage();
        doc.rect(0,0,612,6).fill(c.brand);
        print("IMAN CLEANING SERVICE LLC",x,24,10,c.brand,true);
        print("Order "+summary.order,x+width,24,9,c.muted,false,true);
        rule(43);
        y=58;
      }
      function more() {
        page();
        print("Work summary",x,y,17,c.ink,true);
        print(heading,x+width,y+3,10,c.muted,false,true);
        y+=30;
      }
      function paragraph(value,size,bold=false,color=c.ink) {
        for(const line of wrap(value,width,size,bold)) {
          if(y+size+6>bottom) more();
          print(line,x,y,size,color,bold);
          y+=size+5;
        }
      }
      page();
      print("Cleaning work summary",x,y,24,c.ink,true);
      y+=34;
      paragraph(heading,11,true,c.brand);
      paragraph([summary.customer,visit.service].filter(Boolean).join("   ·   "),11);
      y+=16;
      box(y,65,c.cool);
      const figures=[["CLOCK IN",timeFormat.format(clock.start)],["CLOCK OUT",timeFormat.format(clock.end)],
        ["TOTAL BREAKS",duration(clock.breakMinutes)],["TIME WORKED",duration(clock.workMinutes)]];
      figures.forEach(([title,val],i)=>{
        const left=x+15+i*132;
        print(title,left,y+13,8,c.muted,true);
        print(val,left,y+30,15,c.brand,true);
      });
      y+=76;
      paragraph("New York time. Time worked excludes breaks."+(dateFormat.format(clock.end)!==date?" Clock-out date is "+dateFormat.format(clock.end)+".":""),9,false,c.muted);
      y+=7;
      if(!clock.breaks.length) paragraph("No breaks recorded.",10,false,c.muted);
      clock.breaks.forEach(({start,end,minutes},index)=>{
        if(y+22>bottom) more();
        print("Break "+(index+1),x,y,10,c.ink,true);
        print(time(start)+" to "+time(end),x+83,y,10);
        print(duration(minutes),x+width,y,10,c.muted,false,true);
        y+=20;
      });
      if(y+85>bottom) more();
      y+=16;
      const total=rooms.reduce((n,room)=>n+room.total,0);
      const pending=rooms.reduce((n,room)=>n+room.pending,0);
      print("Service overview",x,y,16,c.ink,true);
      print((total-pending)+" of "+total+" tasks completed",x+width,y+4,10,c.brand,true,true);
      y+=25;
      for(const room of rooms) {
        const lines=wrap(room.title,width-160,11,true);
        const h = 21+lines.length*14;
        if(y+h+(room.pending?86:0)>bottom) more();
        rule(y);
        lines.forEach((line,i)=>print(line,x,y+11+i*14,11,c.ink,true));
        print(room.pending ? room.pending+" incomplete" : "All completed",x+width,y+11,10,room.pending?c.amber:c.green,true,true);
        y+=h;
        if(room.pending) {
          for (const group of room.groups) {
            for (const task of group.tasks) if (!task.done) paragraph("•  " + task.label,10,false,c.amber);
          }
          y+=6;
          const reasons = wrap(room.reason,width-26,10);
          while(reasons.length) {
            if(y+54>bottom) more();
            const lines=reasons.splice(0,Math.max(1,Math.floor((bottom-y-36)/14)));
            const height=36+lines.length*14;
            box(y,height,c.cream);
            print("Reason for unfinished work",x+13,y+9,9,c.amber,true);
            lines.forEach((line,i)=>print(line,x+13,y+25+i*14,10,c.ink));
            y+=height+10;
          }
        }
      }
      if(y+45>bottom) more();
      rule(y);
      y+=16;
      paragraph("The following pages show the checklist for each area of your visit.",10,false,c.muted);
      for (const room of rooms) {
        function roomPage(continued=false) {
          page();
          print("CLEANING CHECKLIST",x,y,9,c.brand,true);
          print(heading,x+width,y,9,c.muted,false,true);
          y+=16;
          paragraph(room.title+(continued?" (continued)":""),17,true);
          y+=3;
        }
        roomPage();
        for(const group of room.groups) {
          const rows=group.tasks.map(task=>({...task,lines:wrap(task.label,width-103,9.2)}));
          const height = row => row.lines.length*11.5+3;
          const title = () => {
            box(y,18,c.cool);
            print(group.title,x+8,y+4,9.3,c.brand,true);
            y+=20;
          };
          if (!rows.length) continue;
          const needed=20+rows.reduce((sum,row)=>sum+height(row),0);
          if(y+Math.min(needed,100)>bottom || (y+needed>bottom && needed<220)) roomPage(true);
          title();
          for(const row of rows) {
            const h=height(row);
            if(y+h>bottom) {roomPage(true);title();}
            if(!row.done) doc.rect(x,y,width,h).fill(c.cream);
            row.lines.forEach((line,i)=>print(line,x+8,y+2+i*11.5,9.2));
            print(row.done?"Completed":"Incomplete",x+width-8,y+2,8.9,row.done?c.green:c.amber,!row.done,true);
            y+=h;
          }
          y+=3;
        }
      }
    }
    const {count}=doc.bufferedPageRange();
    for(let i=0;i<count;i++) {
      doc.switchToPage(i);
      rule(751);
      print("IMAN Cleaning Service LLC   ·   929-232-1930   ·   www.imancleaningservice.com",x,763,8.5,c.muted);
      print("Page "+(i+1)+" of "+count,x+width,763,8.5,c.muted,true,true);
    }
    doc.end();
  });
}
module.exports = {build};
